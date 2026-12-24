// The parts of an agreement, a supplier's evaluation, an approval policy, a plan and a requirement, and of an account's records, found
// under a grant with the organization filters as the record that holds them is (relationship@filter-through).
// Run: ./moq test mr-mantle --spec BuyingPlanningFilters
const id = "BPF"
const orgA = id + "_ORG_A",
    orgB = id + "_ORG_B"
const {system, make, put, organization, user, grants, as, idsOf} =
    ec.resource.script("component://mr-mantle/test/party/RecordScopeFixtures.js")(id, "Buying and planning filters")
const users = {}
const suffixes = {[orgA]: "_A", [orgB]: "_B"}
const REQUIREMENT = "mantle.request.requirement."
const AGREEMENT = "mantle.party.agreement."
// Each entity with the field that names its record, and the other fields a row needs.
const parts = organizationPartyId => ({
    [AGREEMENT + "AgreementItem"]: ["agreementId", {agreementItemSeqId: "01"}],
    [AGREEMENT + "AgreementParty"]: ["agreementId", {partyId: organizationPartyId, roleTypeId: "OrgInternal"}],
    [AGREEMENT + "AgreementTerm"]: ["agreementId", {agreementTermId: true}],
    "mantle.party.supplier.SupplierScorecardMeasure": ["supplierScorecardId", {metricEnumId: "SsmOnTime"}],
    "mantle.party.supplier.SupplierScorecardEvidence": ["supplierScorecardId", {evidenceSeqId: "00001"}],
    "mantle.order.purchase.PurchaseApprovalRule": ["approvalPolicyId", {}],
    [REQUIREMENT + "PlanScheduleState"]: ["planScheduleId", {}],
    [REQUIREMENT + "PlanScheduleFacility"]: ["planScheduleId", {facilityId: true}],
    [REQUIREMENT + "PlanningRunFacility"]: ["planningRunId", {facilityId: true, nodeFacilityId: true}],
    [REQUIREMENT + "PlanningSuggestion"]: ["planningRunId", {planningSuggestionId: true}],
    [REQUIREMENT + "RequirementParty"]: ["requirementId", {requirementPartyId: true, partyId: organizationPartyId,
        roleTypeId: "OrgInternal", fromDate: 0}],
    [REQUIREMENT + "RequirementOrderItem"]: ["requirementId", {orderId: true, orderItemSeqId: "01"}],
    [REQUIREMENT + "RequirementRequestItem"]: ["requirementId", {requestId: true, requestItemSeqId: "01"}],
    [REQUIREMENT + "RequirementSupply"]: ["requirementId", {requirementSupplyId: true}],
    [REQUIREMENT + "WorkRequirementFulfillment"]: ["requirementId", {workEffortId: true, fulfillmentTypeEnumId: "WrfTests"}],
    "mantle.order.OrderRecurrence": ["orderId", {recurCronExpression: "0 0 2 * * ?"}],
    "mantle.party.PartyBadgeScan": ["partyBadgeId", {partyBadgeScanId: true, scanDate: 0}],
    "mantle.party.UserInvitationGroup": ["userInvitationId", {userGroupId: id + "_ONE"}],
    "mantle.party.UserLifecycleOperationStep": ["userLifecycleOperationId", {stepSeqId: "01"}],
    "mantle.record.RecordContentVerification": ["recordContentId", {verificationId: true, verifiedByUserId: users.one, verifiedDate: 0,
        contentHash: "0"}]
})
const PARTS = Object.entries(parts(orgA)).map(([entity, [field]]) => [entity, field])

// the records of an organization, each under the organization's id for it
function records(organizationPartyId) {
    const key = id + suffixes[organizationPartyId]
    put("mantle.facility.Facility", {facilityId: key, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: organizationPartyId})
    put(AGREEMENT + "Agreement", {agreementId: key, organizationPartyId})
    put("mantle.party.supplier.SupplierScorecard", {supplierScorecardId: key, organizationPartyId})
    put("mantle.approval.ApprovalPolicy", {approvalPolicyId: key, organizationPartyId})
    put(REQUIREMENT + "PlanSchedule", {planScheduleId: key, organizationPartyId})
    put(REQUIREMENT + "PlanningRun", {planningRunId: key, organizationPartyId})
    put(REQUIREMENT + "Requirement", {requirementId: key, organizationPartyId})
    put("mantle.order.OrderHeader", {orderId: key, organizationPartyId})
    put("mantle.order.OrderPart", {orderId: key, orderPartSeqId: "01"})
    put("mantle.order.OrderItem", {orderId: key, orderItemSeqId: "01", orderPartSeqId: "01"})
    put("mantle.request.Request", {requestId: key, organizationPartyId})
    put("mantle.request.RequestItem", {requestId: key, requestItemSeqId: "01"})
    put("mantle.work.effort.WorkEffort", {workEffortId: key, organizationPartyId})
    put("mantle.party.PartyBadge", {partyBadgeId: key, organizationPartyId})
    put("mantle.party.UserInvitation", {userInvitationId: key, organizationPartyId})
    put("mantle.party.UserLifecycleOperation", {userLifecycleOperationId: key, organizationPartyId})
    put("mantle.record.RecordContent", {recordContentId: key, recordEntityName: "mantle.request.requirement.Requirement", recordId: key,
        organizationPartyId})
    for (const [entity, [field, fields]] of Object.entries(parts(organizationPartyId)))
        put(entity, {...Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, value === true ? key : value])), [field]: key})
}

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Buying and planning A")
            organization(orgB, "Buying and planning B")
            grants()
            for (const [kind, orgs] of [["one", [orgA]], ["other", [orgB]], ["both", [orgA, orgB]], ["none", []]])
                users[kind] = user(kind, orgs, [], id + "_USER_GRANT")
            users.buyer = user("buyer", [orgA], ["PURCHASE_ORDER_EDIT"], id + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], [], id + "_ADMIN_GRANT")
            for (const organizationPartyId of [orgA, orgB]) records(organizationPartyId)
        })
    }
})

feature("the parts of agreements, evaluations, plans and requirements are found with their record", {
    when() {
        const found = []
        for (const [username, active, organizations] of [[users.one, null, [orgA]], [users.other, null, [orgB]],
            [users.both, null, [orgA, orgB]], [users.none, null, []], [users.admin, orgB, [orgB]]])
            as(username, active, () => {
                const expected = organizations.map(partyId => id + suffixes[partyId]).join()
                for (const [entity, field] of PARTS) {
                    const ids = idsOf(entity, field).join()
                    if (ids !== expected) found.push([username, entity, ids, expected].join(" "))
                }
            })
        return {found, count: PARTS.length}
    },
    then({found, count}) {
        found.join("\n") == ""
        count == 20
    }
})

feature("a link of two agreements is found by who finds both, a badge's scan also where it was scanned", {
    when() {
        system(() => {
            for (const [key, toOrganization] of [["_IN", "_A2"], ["_OUT", "_B"]]) {
                if (toOrganization === "_A2") put(AGREEMENT + "Agreement", {agreementId: id + "_A2", organizationPartyId: orgA})
                put(AGREEMENT + "AgreementAssoc", {agreementAssocId: id + key, agreementId: id + "_A", toAgreementId: id + toOrganization})
            }
            // B's badge at A's door
            put("mantle.party.PartyBadgeScan", {partyBadgeScanId: id + "_DOOR", partyBadgeId: id + "_B", scanDate: 0, facilityId: id + "_A"})
        })
        const read = username => as(username, null, () => ({
            links: idsOf(AGREEMENT + "AgreementAssoc").join(),
            scans: idsOf("mantle.party.PartyBadgeScan").join()
        }))
        return {one: read(users.one), other: read(users.other), both: read(users.both)}
    },
    then({one, other, both}) {
        one.links == "BPF_IN"
        other.links == ""
        both.links == "BPF_IN,BPF_OUT"
        one.scans == "BPF_A,BPF_DOOR"
        other.scans == "BPF_B,BPF_DOOR"
    }
})

feature("a member writes the parts of their organization's records", {
    when() {
        const key = id + "_A"
        return as(users.one, null, () => {
            make(AGREEMENT + "AgreementTerm", {agreementTermId: id + "_NEW", agreementId: key})
            call("update#" + REQUIREMENT + "RequirementSupply", {requirementSupplyId: key, quantity: 3})
            call("update#" + REQUIREMENT + "PlanScheduleState", {planScheduleId: key, lastRunMessage: "Kept"})
            return {
                terms: idsOf(AGREEMENT + "AgreementTerm").join(),
                quantity: String(ec.entity.find(REQUIREMENT + "RequirementSupply").condition("requirementSupplyId", key).one().quantity),
                message: ec.entity.find(REQUIREMENT + "PlanScheduleState").condition("planScheduleId", key).one().lastRunMessage
            }
        })
    },
    then({terms, quantity, message}) {
        terms == "BPF_A,BPF_NEW"
        Number(quantity) == 3
        message == "Kept"
    }
})

// Who may do the work need not find the requirement it is for: the service answers for that, and writes the requirement's parts.
feature("a sister organization's requirement is served by a project's team and by the buyer of its order", {
    when() {
        const S = "mantle.request.WorkRequirementServices."
        const PROJECT = id + "_PRJ",
            ORDER = id + "_PO",
            supplier = id + "_SUP"
        system(() => {
            // B's project, with a manager of A
            make("mantle.work.effort.WorkEffort", {workEffortId: PROJECT, workEffortTypeEnumId: "WetProject", workEffortName: "Sister project",
                ownerPartyId: orgB, visibilityEnumId: "WevWorkGroup", statusId: "WeInProgress"})
            make("mantle.work.effort.WorkEffortParty", {workEffortId: PROJECT, partyId: users.one, roleTypeId: "ProjectManager", fromDate: 0,
                statusId: "WeptAssigned"})
            make("mantle.work.effort.WorkEffort", {workEffortId: PROJECT + "_1", rootWorkEffortId: PROJECT, parentWorkEffortId: PROJECT,
                workEffortTypeEnumId: "WetTask", purposeEnumId: "WepNewFeature", workEffortName: "Sister item", statusId: "WeInProgress"})
            // A buys what B requires
            make("mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId: supplier, organizationName: "Buying and planning supplier"})
            make("mantle.party.PartyRole", {partyId: supplier, roleTypeId: "Supplier"})
            make("mantle.product.Product", {productId: id, productTypeEnumId: "PtAsset", productName: "Buying and planning part"})
            make("mantle.order.OrderHeader", {orderId: ORDER, statusId: "OrderApproved", currencyUomId: "USD"})
            make("mantle.order.OrderPart", {orderId: ORDER, orderPartSeqId: "01", statusId: "OrderApproved", vendorPartyId: supplier,
                customerPartyId: orgA})
            make("mantle.order.OrderItem", {orderId: ORDER, orderItemSeqId: "01", orderPartSeqId: "01", productId: id,
                itemTypeEnumId: "ItemProduct", quantity: 5, unitAmount: 2})
            make(REQUIREMENT + "RequirementOrderItem", {requirementId: id + "_B", orderId: ORDER, orderItemSeqId: "01", quantity: 5})
        })
        const {requirementId} = as(users.one, null, () => call(S + "store#WorkRequirement", {rootWorkEffortId: PROJECT, description: "A need"}))
        const link = {requirementId, workEffortId: PROJECT + "_1"}
        const links = () => ec.entity.find(REQUIREMENT + "WorkRequirementFulfillment").condition(link).disableAuthz().count()
        as(users.one, null, () => call(S + "link#WorkRequirementFulfillment", {...link, fulfillmentTypeEnumId: "WrfImplements"}))
        const linked = links()
        as(users.one, null, () => call(S + "unlink#WorkRequirementFulfillment", link))
        const closed = as(users.buyer, null, () => call("mantle.order.OrderServices.close#PurchaseRemainders", {orderId: ORDER,
            reason: "Not needed"}))
        const left = system(() => ec.entity.find(REQUIREMENT + "RequirementOrderItem")
            .condition({requirementId: id + "_B", orderId: ORDER}).one().quantity)
        return {linked, unlinked: links(), released: closed.closedItems[0].requirements.length, left: String(left)}
    },
    then({linked, unlinked, released, left}) {
        linked == 1
        unlinked == 0
        released == 1
        Number(left) == 0
    }
})
