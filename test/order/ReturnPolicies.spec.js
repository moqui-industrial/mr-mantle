// Customer return policies and authorization (impl-customer-service P9, CS-RETURN-POLICY, CX-RETURNS, CX-APPROVAL; F21, F22,
// F23, F45, F46, F61; mantle.order.ReturnPolicyServices, ReturnPolicies.js): with no policy a return is manual review and its
// authorization needs a reason; the policy saves and their refusals; eligibility under a lock across drafts (shipped and
// invoiced less every return not cancelled); the authorization over approve#Return (the return shipment, no credit,
// responseImmediate N unless the policy and the settlement authority allow it, the RMA stored, the decision, a retry, a stale
// revision); an exception approved through the topic's handler at the message's revision (none and stale refused); a remainder
// closed; a cancel before any effect cancelling the return shipment (F22) and refused after receipt; the RMA link's record kind;
// a return's header changed at its revision within its organization (update#ReturnHeader); the legacy writes (create#Return,
// the item services, the return shipment) a person's call makes only as the return's side.
// Standalone: spec-local organization, customer, stock and users, artifact authorization disabled (the rules are the services'
// own checks). Run: ./moq test mr-mantle --spec ReturnPolicies
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const P = "mantle.order.ReturnPolicyServices."
const prefix = "RTPS"
const org = prefix + "_ORG",
    customer = prefix + "_CUST",
    facility = prefix + "_WH",
    productA = "DEMO_1_1",
    // stocked by the piece and sold by the pair
    productB = prefix + "_PIECE",
    pair = prefix + "_pr"
const users = {}
const ids = {}
let keySeq = 0
const key = () => prefix + "-" + ++keySeq

function party(partyId, name, roleTypeId) {
    svc("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    svc("create#mantle.party.Organization", {partyId, organizationName: name})
    svc("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(kind, permissions) {
    const id = prefix + "_" + kind.toUpperCase()
    users[kind] = id
    svc("create#moqui.security.UserGroup", {userGroupId: id, description: "Return policy " + kind})
    for (const permission of permissions)
        svc("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
    svc("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    svc("create#mantle.party.Person", {partyId: id, firstName: "Returns", lastName: kind})
    svc("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    svc("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    svc("create#mantle.party.PartyRelationship", {
        partyRelationshipId: id,
        fromPartyId: id,
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        fromDate: 0
    })
}
// a call as a user: its result with its refusal code ("" when it succeeds), in its own transaction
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
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")
// a sale of the lines, paid, placed, approved and shipped (invoiced at ship)
function sale(lines) {
    login("john.doe")
    const order = svc("mantle.order.OrderServices.create#Order", {
        vendorPartyId: org,
        customerPartyId: customer,
        facilityId: facility
    })
    for (const [productId, quantity, unitAmount, quantityUomId] of lines) {
        const {orderItemSeqId} = svc("mantle.order.OrderServices.add#OrderProductQuantity", {
            orderId: order.orderId,
            orderPartSeqId: order.orderPartSeqId,
            productId,
            quantity,
            unitAmount
        })
        if (quantityUomId) svc("update#mantle.order.OrderItem", {orderId: order.orderId, orderItemSeqId, quantityUomId})
    }
    svc("mantle.order.OrderServices.place#Order", {orderId: order.orderId})
    svc("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
    svc("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId: order.orderId, orderPartSeqId: order.orderPartSeqId})
    return order.orderId
}
const itemSeq = (orderId, productId) =>
    rows("mantle.order.OrderItem", {orderId}).find(row => row.productId === productId && !row.parentItemSeqId).orderItemSeqId
const line = (orderId, productId, quantity, reason = "RrsnDefective", response = "RrspCredit") => ({
    orderItemSeqId: itemSeq(orderId, productId),
    quantity,
    returnReasonEnumId: reason,
    returnResponseEnumId: response
})
const items = returnId => rows("mantle.order.return.ReturnItem", {returnId}).filter(row => !row.parentItemSeqId)
const shipmentOf = returnId => rows("mantle.shipment.ShipmentItemSource", {returnId})[0]?.shipmentId || null

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "Return policy organization", "OrgInternal")
        svc("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        svc("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        // the organization keeps Mantle's default (returnSettlementRequired N): Mantle answers an immediate item at approval
        party(customer, "Return policy customer", "Customer")
        svc("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        svc("create#mantle.product.Product", {
            productId: productB,
            productName: "Piece",
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea"
        })
        svc("create#moqui.basic.Uom", {uomId: pair, abbreviation: "pr", uomTypeEnumId: "UT_OTHER_MEASURE"})
        svc("create#moqui.basic.UomConversion", {uomId: pair, toUomId: "OTH_ea", conversionFactor: 2})
        for (const productId of [productA, productB])
            svc("mantle.product.AssetServices.receive#Asset", {
                productId,
                facilityId: facility,
                ownerPartyId: org,
                quantity: 20,
                acquireCost: 5
            })
        user("agent", ["SUPPORT_CASE_EDIT"])
        user("editor", ["SUPPORT_CASE_EDIT"])
        user("authorizer", ["RETURN_AUTHORIZE"])
        // a buyer: a supplier return's authorizer, refused a customer return's authorization
        user("buyer", ["SUPPLIER_RETURN_AUTHORIZE"])
        user("receivable", ["RETURN_AUTHORIZE", "RECEIVABLE_EDIT"])
        user("creditor", ["RETURN_AUTHORIZE", "RECEIVABLE_EDIT", "INVOICE_APPROVE"])
        user("manager", ["RETURN_EXCEPTION_APPROVE"])
        user("admin", ["RETURN_POLICY_EDIT"])
        // who settles returns (Marble's Money: receivables and payables) and makes none
        user("accounts", ["RECEIVABLE_EDIT", "PAYABLE_EDIT"])
        // a receiver of the organization's warehouse (BOSS Warehouse), and the customer's own account (the legacy self-service)
        user("receiver", ["STOCK_RECEIVE"])
        svc("create#moqui.security.UserAccount", {
            userId: prefix + "_CUSTOMER",
            username: prefix + "_CUSTOMER",
            partyId: customer,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA",
            timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
        })
        ids.orderId = sale([
            [productA, 4, 20],
            [productB, 1, 20, pair]
        ])
        // productB's two were unpacked and packed again: the issuance keeps the two put back beside the two sent
        const repacked = rows("mantle.product.issuance.AssetIssuance", {orderId: ids.orderId, productId: productB})[0]
        svc("update#mantle.product.issuance.AssetIssuance", {assetIssuanceId: repacked.assetIssuanceId, quantityCancelled: 2})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("with no policy a return is manual review, and its authorization needs a reason", {
    when() {
        const evaluated = run(users.agent, P + "evaluate#ReturnPolicy", {orderId: ids.orderId})
        const submitted = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            orderId: ids.orderId,
            lineList: [line(ids.orderId, productA, 1)],
            customerReference: "JQ-RMA-1"
        })
        ids.manualReturn = submitted.returnId
        const noReason = run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: ids.manualReturn})
        const agentAuthorize = run(users.agent, P + "authorize#Return", {
            operationKey: key(),
            returnId: ids.manualReturn,
            reason: "x"
        })
        const buyerAuthorize = run(users.buyer, P + "authorize#Return", {
            operationKey: key(),
            returnId: ids.manualReturn,
            reason: "x"
        })
        return {
            evaluated,
            submitted,
            noReason,
            agentAuthorize,
            buyerAuthorize,
            header: one("mantle.order.return.ReturnHeader", {returnId: ids.manualReturn})
        }
    },
    then({evaluated, submitted, noReason, agentAuthorize, buyerAuthorize, header}) {
        evaluated.outcome == "ManualReview"
        evaluated.lineRows.find(row => row.productId == productA).eligibleQuantity == "4"
        submitted.error == ""
        submitted.outcome == "ManualReview"
        header.statusId == "ReturnRequested"
        header.manualReview == "Y"
        header.customerReference == "JQ-RMA-1"
        code(noReason) == "REASON_REQUIRED"
        code(agentAuthorize) == "PERMISSION_DENIED"
        code(buyerAuthorize) == "PERMISSION_DENIED"
    }
})

feature("policies: dated rows saved by the administrator, the same conditions refused over the same dates", {
    when() {
        const agent = run(users.agent, P + "save#Policy", {organizationPartyId: org, policyName: "Agent's"})
        const saved = run(users.admin, P + "save#Policy", {
            organizationPartyId: org,
            policyName: "Standard returns",
            windowDays: "30",
            windowFromEnumId: "RpwDelivered",
            authorizationDays: "14",
            allowedReasonEnumIds: "RrsnDefective,RrsnDamagedShip",
            instantCredit: "Y",
            instructions: "Pack the item in its box."
        })
        ids.policyId = saved.returnPolicyId
        const overlap = run(users.admin, P + "save#Policy", {organizationPartyId: org, policyName: "Another default"})
        const badStore = run(users.admin, P + "save#Policy", {
            organizationPartyId: org,
            policyName: "Store",
            productStoreId: "POPC_DEFAULT"
        })
        const reason = run(users.admin, P + "save#ReturnReason", {
            organizationPartyId: org,
            returnReasonEnumId: "RrsnDefective",
            customerLabel: "It does not work",
            evidenceRequired: "Y"
        })
        const found = run(users.authorizer, P + "find#Policies", {organizationPartyId: org})
        return {agent, saved, overlap, badStore, reason, found}
    },
    then({agent, saved, overlap, badStore, reason, found}) {
        code(agent) == "PERMISSION_DENIED"
        saved.error == ""
        code(overlap) == "EQUAL_RANK_OVERLAP"
        code(badStore) == "STORE_UNAVAILABLE"
        reason.error == ""
        found.policies.length == 1
        found.policies[0].state == "In effect"
        found.reasons.length == 1
    }
})

feature("two drafts cannot together return more than was shipped and invoiced", {
    when() {
        const first = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            orderId: ids.orderId,
            draft: true,
            lineList: [line(ids.orderId, productB, 2)]
        })
        // one piece fewer on it: of the pair one piece is left to return
        const piece = {returnId: first.returnId, returnItemSeqId: items(first.returnId)[0].returnItemSeqId}
        svc("update#mantle.order.return.ReturnItem", {...piece, returnQuantity: 1})
        const returnable = svc("mantle.order.ReturnServices.find#ReturnableOrderItems", {returnId: first.returnId}).orderItemInfoList
        svc("update#mantle.order.return.ReturnItem", {...piece, returnQuantity: 2})
        const second = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            orderId: ids.orderId,
            draft: true,
            lineList: [line(ids.orderId, productB, 1)]
        })
        // raising the first draft past what is left, through the checked line save
        const raise = run(users.agent, P + "save#ReturnItem", {
            returnId: first.returnId,
            returnItemSeqId: items(first.returnId)[0].returnItemSeqId,
            returnQuantity: 3
        })
        const evaluated = run(users.agent, P + "evaluate#ReturnPolicy", {orderId: ids.orderId})
        ids.draftReturn = first.returnId
        // a line of an order shipped two months ago, on the same return, is judged by that order's days
        const oldOrderId = sale([
            [productA, 1, 20],
            [productB, 1, 20]
        ])
        for (const issuance of rows("mantle.product.issuance.AssetIssuance", {orderId: oldOrderId}))
            issuance.set("issuedDate", Number(ec.user.nowTimestamp) - 60 * 86400000).update()
        const mixed = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            returnId: first.returnId,
            draft: true,
            lineList: [{...line(oldOrderId, productB, 1), orderId: oldOrderId}]
        })
        const oldLine = items(first.returnId).find(row => row.orderId === oldOrderId)
        run(users.agent, P + "save#ReturnItem", {
            returnId: first.returnId,
            returnItemSeqId: oldLine?.returnItemSeqId,
            returnQuantity: 0
        })
        return {
            mixed,
            oldOrderId,
            first,
            second,
            raise,
            evaluated,
            returnable,
            firstStatus: one("mantle.order.return.ReturnHeader", {returnId: first.returnId}).statusId
        }
    },
    then({mixed, oldOrderId, first, second, raise, evaluated, returnable, firstStatus}) {
        mixed.error == ""
        mixed.lineRows.map(row => (row.orderId == oldOrderId ? "old:" : "new:") + row.exceptions.join()).sort().join(" ") == "new: old:OUTSIDE_WINDOW"
        first.error == ""
        firstStatus == "ReturnCreated"
        code(second) == "QUANTITY_EXCEEDS_ELIGIBLE"
        code(raise) == "QUANTITY_EXCEEDS_ELIGIBLE"
        toDecimal(returnable.find(row => row.productId == productB).returnableQuantity).eq(1)
        evaluated.lineRows.find(row => row.productId == productB).orderedQuantity == "2"
        evaluated.lineRows.find(row => row.productId == productB).eligibleQuantity == "0"
        evaluated.lineRows.find(row => row.productId == productA).eligibleQuantity == "3"
    }
})

feature("an assignee returning to a draft gets a new period and a stale assignment cannot remove it", {
    when() {
        const returnId = ids.draftReturn
        const before = run(users.agent, P + "get#ReturnState", {returnId}).returnRow
        const assign = (assigneePartyId, returnPartyId, sourceRevision) =>
            run(users.agent, P + "assign#Return", {returnId, assigneePartyId, returnPartyId, sourceRevision})
        const moved = assign(users.authorizer, before.returnPartyId, before.revision)
        const back = assign(users.agent, moved.returnPartyId)
        const stale = assign(null, before.returnPartyId)
        const same = assign(users.agent, back.returnPartyId)
        const periods = rows("mantle.order.return.ReturnParty", {returnId, roleTypeId: "Assignee"})
        return {before, moved, back, stale, same, periods}
    },
    then({before, moved, back, stale, same, periods}) {
        !!before.returnPartyId
        moved.error == ""
        back.error == ""
        before.returnPartyId != back.returnPartyId
        code(stale) == "STALE_REVISION"
        same.returnPartyId == back.returnPartyId
        periods.length == 3
        periods.filter(row => !row.thruDate).map(row => row.returnPartyId) == [back.returnPartyId]
    }
})

feature(
    "authorize: the return shipment and no credit, responses not immediate without the settlement authority, the RMA stored",
    {
        when() {
            const submitted = run(users.agent, P + "submit#CustomerReturn", {
                operationKey: key(),
                orderId: ids.orderId,
                lineList: [line(ids.orderId, productA, 1)]
            })
            ids.authorizedReturn = submitted.returnId
            const stale = run(users.authorizer, P + "authorize#Return", {
                operationKey: key(),
                returnId: submitted.returnId,
                sourceRevision: "1"
            })
            const opKey = key()
            const authorized = run(users.authorizer, P + "authorize#Return", {
                operationKey: opKey,
                returnId: submitted.returnId,
                sourceRevision: submitted.sourceRevision,
                immediate: true
            })
            const retry = run(users.authorizer, P + "authorize#Return", {
                operationKey: opKey,
                returnId: submitted.returnId,
                sourceRevision: submitted.sourceRevision,
                immediate: true
            })
            const header = one("mantle.order.return.ReturnHeader", {returnId: submitted.returnId})
            return {
                submitted,
                stale,
                authorized,
                retry,
                header,
                item: items(submitted.returnId)[0],
                billings: rows("mantle.order.return.ReturnItemBilling", {returnId: submitted.returnId}).length,
                rma: rows("mantle.record.RecordContent", {
                    recordEntityName:"mantle.order.return.ReturnHeader", recordId: submitted.returnId,
                    contentTypeEnumId: "RtcntAuthorization"
                }),
                decisions: rows("mantle.order.return.ReturnEvent", {returnId: submitted.returnId})
            }
        },
        then({submitted, stale, authorized, retry, header, item, billings, rma, decisions}) {
            submitted.outcome == "Eligible"
            submitted.returnPolicyId == ids.policyId
            code(stale) == "STALE_REVISION"
            authorized.error == ""
            authorized.result.resultCode == "AUTHORIZED"
            authorized.result.shipmentId != null
            authorized.result.immediateItems.length == 0
            retry.result.alreadyApplied == true
            header.statusId == "ReturnApproved"
            header.authorizationExpireDate != null
            header.returnPolicyId == ids.policyId
            item.responseImmediate == "N"
            billings == 0
            rma.length == 1
            decisions.length == 1
            decisions[0].eventEnumId == "RdAuthorized"
            decisions[0].sourceRevision == submitted.sourceRevision
        }
    }
)

feature(
    "an instant credit at authorization needs the policy and the settlement authority, INVOICE_APPROVE where Mantle answers it",
    {
        when() {
            const submit = () =>
                run(users.agent, P + "submit#CustomerReturn", {
                    operationKey: key(),
                    orderId: ids.orderId,
                    lineList: [line(ids.orderId, productA, 1)]
                }).returnId
            // RECEIVABLE_EDIT without INVOICE_APPROVE: authorized, the credit waits for receipt (F-P9-6)
            const waitingId = submit()
            const waiting = run(users.receivable, P + "authorize#Return", {
                operationKey: key(),
                returnId: waitingId,
                immediate: true
            })
            const submitted = submit()
            const authorized = run(users.creditor, P + "authorize#Return", {
                operationKey: key(),
                returnId: submitted,
                immediate: true
            })
            ids.immediateReturn = submitted
            return {
                waiting,
                waitingItem: items(waitingId)[0],
                waitingBillings: rows("mantle.order.return.ReturnItemBilling", {returnId: waitingId}).length,
                authorized,
                item: items(submitted)[0],
                billings: rows("mantle.order.return.ReturnItemBilling", {returnId: submitted}).length
            }
        },
        then({waiting, waitingItem, waitingBillings, authorized, item, billings}) {
            waiting.error == ""
            waiting.result.immediateItems.length == 0
            waitingItem.responseImmediate == "N"
            waitingBillings == 0
            authorized.error == ""
            authorized.result.immediateItems.length == 1
            item.responseImmediate == "Y"
            billings == 1
        }
    }
)

feature("v5.0.0-2.3.1: an exception: the reason the policy does not allow, approved through the topic at the message's revision", {
    when() {
        // the manual-review draft of feature 1 is cancelled so its unit is free again
        run(users.agent, P + "cancel#CustomerReturn", {returnId: ids.manualReturn})
        const submitted = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            orderId: ids.orderId,
            lineList: [line(ids.orderId, productA, 1, "RrsnDidNotWant")],
            exceptionReason: "Long-standing customer"
        })
        ids.exceptionReturn = submitted.returnId
        const blocked = run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: submitted.returnId})
        const noRevision = run(users.manager, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {}
        })
        // nor does a direct decision that names none
        const blind = ["approve", "refuse"].map(decision =>
            run(users.manager, P + "decide#ReturnException", {returnId: submitted.returnId, decision, reason: "Spec"})
        )
        const staleMessage = run(users.manager, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: "1"}
        })
        const refuseNoReason = run(users.manager, P + "refuse#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: submitted.sourceRevision}
        })
        // the agent who entered the return and asked for the exception, made an approver too, may not approve it (SEC-BAP-112)
        svc("create#moqui.security.UserGroupPermission", {
            userGroupId: users.agent,
            userPermissionId: "RETURN_EXCEPTION_APPROVE",
            fromDate: 0
        })
        const selfApproved = run(users.agent, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: submitted.sourceRevision}
        })
        // a team of one manager: where the organization's ServicePolicy allows it (returnExceptionSelfApproval), they approve
        svc("create#mantle.request.support.ServicePolicy", {
            servicePolicyId: prefix + "_SP",
            organizationPartyId: org,
            fromDate: 0,
            returnExceptionSelfApproval: "Y"
        })
        const selfAllowed = run(users.agent, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: submitted.sourceRevision}
        })
        ec.entity
            .find("mantle.request.support.ServicePolicy")
            .condition({servicePolicyId: prefix + "_SP"})
            .disableAuthz()
            .deleteAll()
        ec.entity
            .find("moqui.security.UserGroupPermission")
            .condition({userGroupId: users.agent, userPermissionId: "RETURN_EXCEPTION_APPROVE"})
            .disableAuthz()
            .deleteAll()
        // approving an exception approved at the revision answers it
        const again = run(users.manager, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: submitted.sourceRevision}
        })
        const exceptionRows = rows("mantle.approval.Approval", {
            approvalKindEnumId: "RakReturnException",
            recordId: submitted.returnId
        })
        const selfRows = rows("mantle.approval.ApprovalDecision", {approvalId: exceptionRows[0]?.approvalId})
        const asked = rows("mantle.order.return.ReturnExceptionRequest", {approvalId: exceptionRows[0]?.approvalId})[0]
        // the return changes after the approval: it no longer holds, and the manager approves it again at its new revision
        svc("update#mantle.order.return.ReturnHeader", {returnId: submitted.returnId, customerReference: "Changed after"})
        const changed = run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: submitted.returnId})
        // who saves a line of the return is an author of it too, and as an approver leaves its exception to another
        const edited = run(users.editor, P + "save#ReturnItem", {
            returnId: submitted.returnId,
            returnItemSeqId: items(submitted.returnId)[0].returnItemSeqId,
            returnReasonEnumId: "RrsnDidNotWant"
        })
        const revision = ec.resource.script("component://mr-mantle/service/mantle/order/ReturnPolicies.js").revisionOf(submitted.returnId)
        const editorApproves = {userGroupId: users.editor, userPermissionId: "RETURN_EXCEPTION_APPROVE"}
        svc("create#moqui.security.UserGroupPermission", {...editorApproves, fromDate: 0})
        const byEditor = run(users.editor, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: revision}
        })
        ec.entity.find("moqui.security.UserGroupPermission").condition(editorApproves).disableAuthz().deleteAll()
        const approved = run(users.manager, P + "approve#ReturnException", {
            recordEntityName: "mantle.order.return.ReturnHeader",
            recordId: submitted.returnId,
            message: {sourceRevision: revision}
        })
        const authorized = run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: submitted.returnId})
        return {
            submitted,
            blocked,
            noRevision,
            blind,
            staleMessage,
            refuseNoReason,
            selfApproved,
            selfAllowed,
            again,
            exceptionRows,
            selfRows,
            asked,
            changed,
            edited,
            byEditor,
            approved,
            authorized
        }
    },
    then(r) {
        const {submitted, blocked, noRevision, staleMessage, refuseNoReason, selfApproved, selfAllowed, approved, authorized} = r
        r.blind.every(out => code(out) == "REVISION_REQUIRED")
        code(selfApproved) == "SELF_APPROVAL"
        code(selfAllowed) == ""
        // one approval of the exception, asked by the agent at submit and approved by them under the policy, marked
        r.exceptionRows.length == 1
        r.exceptionRows[0].statusId == "ApvApproved"
        // the second approval answered the first: one decision, the agent's, marked self-approved
        r.selfRows.length == 1
        r.selfRows[0].isSelfApproved == "Y"
        r.asked.exceptionText.length > 0
        code(r.again) == ""
        code(r.changed) == "EXCEPTION_REQUIRED"
        r.edited.error == ""
        code(r.byEditor) == "SELF_APPROVAL"
        submitted.outcome == "ExceptionRequired"
        submitted.exceptions.includes("REASON_NOT_ALLOWED")
        submitted.exceptionNotified == 1
        code(blocked) == "EXCEPTION_REQUIRED"
        code(noRevision) == "REVISION_REQUIRED"
        code(staleMessage) == "STALE_REVISION"
        code(refuseNoReason) == "REASON_REQUIRED"
        approved.error == ""
        authorized.error == ""
        authorized.result.resultCode == "AUTHORIZED"
    }
})

feature("cancel before any effect cancels the return shipment; a cancel after receipt and a close with nothing awaited refused", {
    when() {
        const shipmentId = shipmentOf(ids.exceptionReturn)
        const cancelled = run(users.authorizer, P + "cancel#CustomerReturn", {
            returnId: ids.exceptionReturn,
            reason: "Customer kept it"
        })
        const shipment = one("mantle.shipment.Shipment", {shipmentId})
        // one unit of the immediate return arrived (its received quantity, as a receipt records it)
        login("john.doe")
        const source = rows("mantle.shipment.ShipmentItemSource", {returnId: ids.immediateReturn})[0]
        svc("update#mantle.order.return.ReturnItem", {
            returnId: ids.immediateReturn,
            returnItemSeqId: source.returnItemSeqId,
            receivedQuantity: 1
        })
        const afterReceipt = run(users.authorizer, P + "cancel#CustomerReturn", {returnId: ids.immediateReturn, reason: "x"})
        const notAwaiting = run(users.authorizer, P + "close#ReturnRemainder", {returnId: ids.manualReturn, reason: "x"})
        return {cancelled, shipment, afterReceipt, notAwaiting}
    },
    then({cancelled, shipment, afterReceipt, notAwaiting}) {
        cancelled.statusId == "ReturnCancelled"
        shipment.statusId == "ShipCancelled"
        code(afterReceipt) == "RETURN_HAS_EFFECT"
        code(notAwaiting) == "RETURN_NOT_AWAITING"
    }
})

feature("closing a return remainder keeps only handled shipment quantities and cancels a shipment with none", {
    when() {
        const productId = prefix + "_REMAINDER"
        svc("create#mantle.product.Product", {
            productId,
            productName: "Returned stock for the remainder check",
            ownerPartyId: org,
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            assetClassEnumId: "AsClsInventoryFin",
            returnable: "Y"
        })
        svc("mantle.product.AssetServices.receive#Asset", {productId, facilityId: facility, ownerPartyId: org, quantity: 4})
        svc("create#mantle.facility.FacilityLocation", {
            facilityId: facility,
            locationSeqId: "REMAINDER_Q",
            locationTypeEnumId: "FltQuarantine"
        })
        const orderId = sale([
            [productId, 4, 6],
            [productA, 1, 20]
        ])
        const prepare = (quantity, otherProductId = null) => {
            const {returnId} = run(users.agent, P + "submit#CustomerReturn", {
                operationKey: key(),
                orderId,
                lineList: [line(orderId, productId, quantity), ...(otherProductId ? [line(orderId, otherProductId, 1)] : [])]
            })
            run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId, reason: "Verify the remainder"})
            const shipmentId = shipmentOf(returnId)
            const closing = items(returnId).find(row => row.productId === productId)
            return {returnId, shipmentId, returnItemSeqId: closing.returnItemSeqId}
        }
        const close = record => {
            const out = run(users.authorizer, P + "close#ReturnRemainder", {
                returnId: record.returnId,
                returnItemSeqId: record.returnItemSeqId,
                reason: "The remainder will not arrive"
            })
            return {
                error: out.error,
                header: one("mantle.order.return.ReturnHeader", {returnId: record.returnId}),
                shipment: one("mantle.shipment.Shipment", {shipmentId: record.shipmentId}),
                source: rows("mantle.shipment.ShipmentItemSource", {returnId: record.returnId})[0],
                receipts: rows("mantle.product.receipt.AssetReceipt", {returnId: record.returnId}),
                item: items(record.returnId)[0]
            }
        }
        const empty = close(prepare(1))
        // one of two items closed: the shipment waits for the other, its line of the closed one lowered to nothing
        const open = prepare(1, productA)
        const waiting = close(open)
        waiting.lines = rows("mantle.shipment.ShipmentItem", {shipmentId: open.shipmentId})
        // the organization's AccountingPolicy (R42)
        const switches = returnSettlementRequired =>
            svc("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
                organizationPartyId: org,
                settings: {returnSettlementRequired},
                changeReason: "Spec settlement"
            })
        const original = ec.resource
            .script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
            .accounting(org).returnSettlementRequired
        switches("Y")
        try {
            const partial = prepare(2)
            const received = run(users.receiver, "mantle.shipment.WarehouseTaskServices.receive#ReturnItems", {
                operationKey: key(),
                shipmentId: partial.shipmentId,
                itemList: [{returnId: partial.returnId, returnItemSeqId: partial.returnItemSeqId, quantityAccepted: 1}]
            })
            return {empty, waiting, received, partial: close(partial)}
        } finally {
            switches(original)
        }
    },
    then({empty, waiting, received, partial}) {
        empty.error == ""
        empty.header.statusId == "ReturnCancelled"
        empty.shipment.statusId == "ShipCancelled"
        empty.source.statusId == "SisCancelled"
        empty.source.quantity == 0 && empty.source.quantityNotHandled == 0
        empty.receipts.length == 0
        waiting.error == ""
        waiting.header.statusId == "ReturnApproved"
        !["ShipCancelled", "ShipDelivered"].includes(waiting.shipment.statusId)
        waiting.lines.find(row => row.productId == prefix + "_REMAINDER").quantity == 0
        waiting.lines.find(row => row.productId != prefix + "_REMAINDER").quantity == 1
        received.error == ""
        partial.error == ""
        partial.header.statusId == "ReturnReceived"
        partial.shipment.statusId == "ShipDelivered"
        partial.source.statusId == "SisReceived"
        partial.source.quantity == 1 && partial.source.quantityNotHandled == 0
        partial.item.returnQuantity == 1 && partial.item.receivedQuantity == 1
        partial.receipts.length == 1 && partial.receipts[0].quantityAccepted == 1
    }
})

feature("the rest of a return received in part is still expected: no other return takes it until it is closed", {
    when() {
        const orderId = sale([[productA, 3, 20]])
        const submit = (quantity, response) =>
            run(users.agent, P + "submit#CustomerReturn", {
                operationKey: key(),
                orderId,
                draft: quantity < 3,
                lineList: [line(orderId, productA, quantity, "RrsnDefective", response)]
            })
        const {returnId} = submit(3, "RrspManual")
        run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId, reason: "Three come back"})
        const shipmentId = shipmentOf(returnId)
        svc("mantle.shipment.ShipmentServices.receive#ShipmentProduct", {
            ...{shipmentId, productId: productA, facilityId: facility, quantityAccepted: 1, statusId: "AstOnHold"}
        })
        svc("mantle.shipment.ShipmentServices.deliver#Shipment", {shipmentId})
        const part = items(returnId)[0]
        const left = () =>
            toDecimal(
                svc("mantle.order.ReturnServices.calculate#OrderItemReturnable", {orderId, orderItemSeqId: part.orderItemSeqId})
                    .returnableQuantity
            ).toNumber()
        const expected = left()
        // of an item completed as it is, no more comes
        const {receivableOf} = ec.resource.script("component://mr-mantle/service/mantle/order/ReturnHeaders.js")
        const receivable = [part.statusId, "ReturnCompleted"].map(statusId => receivableOf(Object.assign({}, part, {statusId})).toNumber())
        const found = run(users.agent, P + "find#ServiceReturns", {view: "manual", orderId}).returnRows
        const early = submit(2, "RrspCredit")
        const closed = run(users.authorizer, P + "close#ReturnRemainder", {returnId, reason: "Two stay out"})
        const [item] = items(returnId)
        return {part, expected, receivable, row: found[0], early, closed, item, left: left(), later: submit(2, "RrspCredit")}
    },
    then({part, expected, receivable, row, early, closed, item, left, later}) {
        part.statusId == "ReturnManResp" && part.returnQuantity == 1 && part.receivedQuantity == 1
        expected == 0
        receivable == [3, 1]
        row.authorizedQuantity == "3"
        code(early) == "QUANTITY_EXCEEDS_ELIGIBLE"
        closed.error == "" && closed.statusId == "ReturnManResp" && closed.closedItems[0].closedQuantity == "2"
        item.statusId == "ReturnManResp" && item.returnQuantity == 1
        left == 2
        later.error == ""
    }
})

feature("a replacement at authorization where the organization does not settle separately: only an advance replacement", {
    when() {
        // the unit the cancelled exception return freed, for a replacement
        const submitted = run(users.agent, P + "submit#CustomerReturn", {
            operationKey: key(),
            orderId: ids.orderId,
            lineList: [line(ids.orderId, productA, 1, "RrsnDefective", "RrspReplace")]
        })
        const refused = run(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: submitted.returnId})
        const refusedItem = items(submitted.returnId)[0]
        const refusedStatus = one("mantle.order.return.ReturnHeader", {returnId: submitted.returnId}).statusId
        // the policy changed from now to allow an advance replacement
        const changed = run(users.admin, P + "save#Policy", {returnPolicyId: ids.policyId, advanceReplacement: "Y"})
        // the product to replace is another organization's: under the filters of the authorizer's own
        const {held} = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const authorized = held(users.authorizer, P + "authorize#Return", {operationKey: key(), returnId: submitted.returnId})
        // the replacing row names the one it replaces as previousReturnPolicyId (K3); find#Policies keeps previousPolicyId
        const replacing = one("mantle.order.return.ReturnPolicy", {returnPolicyId: changed.returnPolicyId})
        const shown = run(users.authorizer, P + "find#Policies", {organizationPartyId: org, returnPolicyId: changed.returnPolicyId})
        return {refused, refusedItem, refusedStatus, changed, authorized, item: items(submitted.returnId)[0], replacing, shown}
    },
    then({refused, refusedItem, refusedStatus, changed, authorized, item, replacing, shown}) {
        replacing.previousReturnPolicyId == ids.policyId
        shown.policies[0].previousPolicyId == ids.policyId
        code(refused) == "REPLACEMENT_AFTER_RECEIPT"
        !refusedItem.replacementOrderId
        refusedStatus == "ReturnRequested"
        changed.error == ""
        authorized.error == ""
        authorized.result.resultCode == "AUTHORIZED"
        item.replacementOrderId != null
    }
})

feature("the RMA link's record kind, and the RMA print", {
    when() {
        const access = ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js")
        const record = access.recordOf("ReturnHeader", ids.authorizedReturn)
        const cancelledRecord = access.recordOf("ReturnHeader", ids.exceptionReturn)
        const printed = run(users.agent, P + "get#ReturnAuthorizationPrint", {returnId: ids.authorizedReturn})
        const draftPrint = run(users.agent, P + "get#ReturnAuthorizationPrint", {returnId: ids.draftReturn})
        const found = run(users.agent, P + "find#ServiceReturns", {view: "authorized", customerPartyId: customer})
        return {record, cancelledRecord, printed, draftPrint, found}
    },
    then({record, cancelledRecord, printed, draftPrint, found}) {
        record.organizationPartyId == org
        record.partyId == customer
        cancelledRecord == null
        printed.printHtml.includes("Pack the item in its box.")
        code(draftPrint) == "RETURN_NOT_AUTHORIZED"
        found.returnRows.some(row => row.returnId == ids.authorizedReturn)
        found.amountsWithheld == true
    }
})

feature("a return's header changes at its revision within its organization: stale, foreign and closed changes refused", {
    when() {
        login("john.doe")
        const header = returnId => one("mantle.order.return.ReturnHeader", {returnId})
        const returnId = svc("mantle.order.ReturnServices.create#Return", {
            vendorPartyId: org,
            customerPartyId: customer,
            facilityId: facility
        }).returnId
        // the customer's shipping address, the organization's own, and another organization's warehouse
        for (const [partyId, contactMechId] of [
            [customer, prefix + "_CUST_ADDR"],
            [org, prefix + "_ORG_ADDR"]
        ]) {
            svc("create#mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtPostalAddress"})
            svc("create#mantle.party.contact.PostalAddress", {contactMechId, address1: "1 Return St", city: "Springfield"})
            svc("create#mantle.party.contact.PartyContactMech", {
                partyContactMechId: contactMechId + "_LINK",
                partyId,
                contactMechId,
                contactMechPurposeId: "PostalShippingDest",
                fromDate: 0
            })
        }
        party(prefix + "_OTHER", "Return policy other organization", "OrgInternal")
        svc("create#mantle.facility.Facility", {
            facilityId: prefix + "_OTHER_WH",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: prefix + "_OTHER"
        })
        const U = "mantle.order.ReturnServices.update#ReturnHeader"
        const shown = String(Number(header(returnId).lastUpdatedStamp))
        const change = {returnId, postalContactMechId: prefix + "_CUST_ADDR", customerReference: "JQ-HDR-1"}
        const nonHolder = run(users.manager, U, Object.assign({lastUpdatedStamp: shown}, change))
        const changed = run(users.authorizer, U, Object.assign({lastUpdatedStamp: shown}, change))
        const after = header(returnId)
        const stale = run(users.authorizer, U, {returnId, lastUpdatedStamp: shown, shipmentMethodEnumId: "ShMthGround"})
        const foreignFacility = run(users.authorizer, U, {returnId, facilityId: prefix + "_OTHER_WH"})
        const foreignAddress = run(users.authorizer, U, {returnId, postalContactMechId: prefix + "_ORG_ADDR"})
        const closed = run(users.authorizer, U, {returnId: ids.exceptionReturn, customerReference: "late"})
        // the address shown, since ended, does not block a change of another field; only a changed field is checked
        login("john.doe")
        svc("update#mantle.party.contact.PartyContactMech", {
            partyContactMechId: prefix + "_CUST_ADDR_LINK",
            thruDate: ec.user.nowTimestamp
        })
        const besideEnded = run(users.authorizer, U, {
            returnId,
            postalContactMechId: prefix + "_CUST_ADDR",
            shipmentMethodEnumId: "ShMthGround"
        })
        // another organization's return is not found, for a holder and a non-holder alike
        login("john.doe")
        const otherReturnId = svc("mantle.order.ReturnServices.create#Return", {
            vendorPartyId: prefix + "_OTHER",
            customerPartyId: customer
        }).returnId
        const otherHolder = run(users.authorizer, U, {returnId: otherReturnId, customerReference: "probe"})
        const otherNonHolder = run(users.manager, U, {returnId: otherReturnId, customerReference: "probe"})
        return {
            nonHolder,
            changed,
            after,
            stale,
            foreignFacility,
            foreignAddress,
            closed,
            besideEnded,
            otherHolder,
            otherNonHolder
        }
    },
    then({nonHolder, changed, after, stale, foreignFacility, foreignAddress, closed, besideEnded, otherHolder, otherNonHolder}) {
        besideEnded.error == ""
        besideEnded.changed == true
        code(otherHolder) == "RECORD_UNAVAILABLE"
        code(otherNonHolder) == "RECORD_UNAVAILABLE"
        code(nonHolder) == "PERMISSION_DENIED"
        changed.error == ""
        changed.changed == true
        after.postalContactMechId == prefix + "_CUST_ADDR"
        after.customerReference == "JQ-HDR-1"
        after.facilityId == facility
        code(stale) == "STALE_REVISION"
        code(foreignFacility) == "FACILITY_UNAVAILABLE"
        code(foreignAddress) == "CONTACT_UNAVAILABLE"
        code(closed) == "RETURN_CLOSED"
    }
})

// Mantle's legacy return writes, which asked no one, are the return's side's for a person's call (ReturnHeaders.js
// requirePersonWrite): a receivables and payables editor makes and changes no return, a customer return's authorizer and a
// supplier return's buyer each their own side's, and another organization's return is not found
feature(
    "a return's legacy writes are its side's: create#Return, an item and the return shipment refused to whoever only settles",
    {
        when() {
            const R = "mantle.order.ReturnServices."
            const supplier = prefix + "_SUPP"
            if (!one("mantle.party.Party", {partyId: supplier})) party(supplier, "Return policy supplier", "Supplier")
            if (!one("mantle.party.Party", {partyId: prefix + "_OTHER"}))
                party(prefix + "_OTHER", "Return policy other organization", "OrgInternal")
            const customerReturn = {vendorPartyId: org, customerPartyId: customer, facilityId: facility}
            const accountsCreate = run(users.accounts, R + "create#Return", customerReturn)
            const buyerCreate = run(users.buyer, R + "create#Return", customerReturn)
            const created = run(users.authorizer, R + "create#Return", customerReturn)
            const supplierCreated = run(users.buyer, R + "create#Return", {vendorPartyId: supplier, customerPartyId: org})
            const foreign = run(users.authorizer, R + "create#Return", {
                vendorPartyId: prefix + "_OTHER",
                customerPartyId: customer
            })
            const accountsShipment = run(users.accounts, R + "create#ReturnShipment", {returnId: created.returnId})
            const accountsResponses = run(users.accounts, R + "process#ReturnItemResponses", {returnId: supplierCreated.returnId})
            return {accountsCreate, buyerCreate, created, supplierCreated, foreign, accountsShipment, accountsResponses}
        },
        then({accountsCreate, buyerCreate, created, supplierCreated, foreign, accountsShipment, accountsResponses}) {
            code(accountsCreate) == "PERMISSION_DENIED" && !accountsCreate.returnId
            code(buyerCreate) == "PERMISSION_DENIED"
            created.error == "" && !!created.returnId
            supplierCreated.error == "" && !!supplierCreated.returnId
            code(foreign) == "RECORD_UNAVAILABLE"
            code(accountsShipment) == "PERMISSION_DENIED"
            code(accountsResponses) == "PERMISSION_DENIED"
        }
    }
)

// the receiver's branch, as BOSS Warehouse calls it: a new return of the facility's own organization, an item and the return
// shipment on it; a new return for another organization through its own facility refused, and another organization's
// return not found; the customer's own write on a return no longer open refused
feature(
    "a return's legacy writes by a receiver of its facility, within the facility's organization; the customer's own only while open",
    {
        when() {
            const R = "mantle.order.ReturnServices."
            const other = prefix + "_OTHER",
                otherFacility = prefix + "_OTHER_WH"
            if (!one("mantle.facility.Facility", {facilityId: otherFacility}))
                svc("create#mantle.facility.Facility", {
                    facilityId: otherFacility,
                    facilityTypeEnumId: "FcTpWarehouse",
                    ownerPartyId: other
                })
            const orderId = sale([[productA, 1, 20]])
            const created = run(users.receiver, R + "create#Return", {
                vendorPartyId: org,
                customerPartyId: customer,
                facilityId: facility
            })
            const added = run(users.receiver, R + "add#OrderItemToReturn", {
                returnId: created.returnId,
                orderId,
                orderItemSeqId: itemSeq(orderId, productA),
                returnQuantity: 1,
                returnReasonEnumId: "RrsnDefective",
                returnResponseEnumId: "RrspCredit"
            })
            const forOther = run(users.receiver, R + "create#Return", {
                vendorPartyId: other,
                customerPartyId: customer,
                facilityId: facility
            })
            const otherReturnId = svc(R + "create#Return", {
                vendorPartyId: other,
                customerPartyId: customer,
                facilityId: otherFacility
            }).returnId
            const otherShipment = run(users.receiver, R + "create#ReturnShipment", {returnId: otherReturnId})
            // approved as approve#Return leaves its rows; the customer's own change of a line refused, the receiver's shipment made
            for (const row of [
                ec.entity.find("mantle.order.return.ReturnHeader").condition("returnId", created.returnId).one(),
                ...Array.from(ec.entity.find("mantle.order.return.ReturnItem").condition("returnId", created.returnId).list())
            ])
                row.set("statusId", "ReturnApproved").update()
            const customerChange = run(prefix + "_CUSTOMER", R + "update#ReturnItem", {
                returnId: created.returnId,
                returnItemSeqId: added.returnItemSeqId,
                returnReasonEnumId: "RrsnDidNotWant"
            })
            const shipped = run(users.receiver, R + "create#ReturnShipment", {returnId: created.returnId})
            return {created, added, forOther, otherShipment, customerChange, shipped}
        },
        then({created, added, forOther, otherShipment, customerChange, shipped}) {
            created.error == "" && !!created.returnId
            added.error == "" && !!added.returnItemSeqId
            code(forOther) == "RECORD_UNAVAILABLE"
            code(otherShipment) == "RECORD_UNAVAILABLE"
            code(customerChange) == "PERMISSION_DENIED"
            shipped.error == "" && !!shipped.shipmentId
        }
    }
)

feature("a returned charge's quantity is raised up to the charge billed, less what another return takes", {
    when() {
        login("john.doe")
        const O = "mantle.order.OrderServices."
        const {orderId, orderPartSeqId} = svc(O + "create#Order", {vendorPartyId: org, customerPartyId: customer, facilityId: facility})
        svc(O + "add#OrderProductQuantity", {orderId, orderPartSeqId, productId: productA, quantity: 1, unitAmount: 20})
        const {orderItemSeqId} = svc(O + "create#OrderItem", {
            orderId,
            orderPartSeqId,
            itemTypeEnumId: "ItemMiscCharge",
            itemDescription: "Handling",
            quantity: 2,
            unitAmount: 5
        })
        svc(O + "place#Order", {orderId})
        svc(O + "approve#Order", {orderId})
        svc("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId, orderPartSeqId})
        const [first, second] = [1, 2].map(() => {
            const {returnId} = svc("mantle.order.ReturnServices.create#Return", {
                vendorPartyId: org,
                customerPartyId: customer,
                facilityId: facility
            })
            const {returnItemSeqId} = svc("mantle.order.ReturnServices.add#OrderItemToReturn", {
                returnId,
                orderId,
                orderItemSeqId,
                returnQuantity: 1,
                returnPrice: 5,
                returnReasonEnumId: "RrsnDefective",
                returnResponseEnumId: "RrspCredit"
            })
            return {returnId, returnItemSeqId}
        })
        const raise = values => run("john.doe", "mantle.order.ReturnServices.update#ReturnItem", {...first, ...values})
        const held = [{returnQuantity: 2}, {returnPrice: 6}, {returnPrice: 4}].map(values => code(raise(values)))
        svc("mantle.order.ReturnServices.delete#ReturnItem", second)
        const raised = code(raise({returnQuantity: 2, returnPrice: 5}))
        const item = one("mantle.order.return.ReturnItem", first)
        return {held, raised, quantity: toDecimal(item.returnQuantity).toNumber(), price: toDecimal(item.returnPrice).toNumber()}
    },
    then({held, raised, quantity, price}) {
        held == ["PRICE_ABOVE_BILLED", "PRICE_ABOVE_BILLED", ""]
        raised == "" && quantity == 2 && price == 5
    }
})

feature("a return item's price is the one billed when none is given, or a lower one", {
    when() {
        const orderId = sale([
            [productA, 1, 20],
            [productB, 1, 10]
        ])
        const returnId = svc("mantle.order.ReturnServices.create#Return", {
            vendorPartyId: org,
            customerPartyId: customer,
            facilityId: facility
        }).returnId
        for (const [productId, returnPrice] of [
            [productA, null],
            [productB, "8"]
        ])
            svc("mantle.order.ReturnServices.add#OrderItemToReturn", {
                returnId,
                orderId,
                orderItemSeqId: itemSeq(orderId, productId),
                returnQuantity: 1,
                returnPrice,
                returnReasonEnumId: "RrsnDefective",
                returnResponseEnumId: "RrspCredit"
            })
        return Object.fromEntries(items(returnId).map(row => [row.productId, toDecimal(row.returnPrice).toNumber()]))
    },
    then(prices) {
        prices[productA] == 20
        prices[productB] == 8
    }
})
