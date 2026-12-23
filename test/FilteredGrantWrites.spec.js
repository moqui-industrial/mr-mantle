// What a user under a filtered grant (MANTLE_USER_ORG; write-filters at refuse) does with records that rightly name no
// organization of theirs, or a sister company's, once the service has answered for the record: a support request filed by one
// outside the support team becomes a case of the team's queue; a file goes on a request of no organization, on a shared
// contact and on a message, is taken off with its comment, and goes on a sister company's asset at our facility; our order takes
// stock a sister company owns there, issued and taken back in the sister's books; a sister company's order is packed at our
// facility, and part of its stock is moved within it; a member of a sister company's project asks for a milestone's approval,
// which its manager gives, and records a requirement.
// Each service is granted by name, with the filters, as an application's screens grant it. Standalone: spec-local
// organizations, users, facility, product and project. Run: ./moq test mr-mantle --spec FilteredGrantWrites
const org = "FGW_ORG",
    sister = "FGW_SISTER",
    customer = "FGW_CUST",
    contact = "FGW_CONTACT",
    facilityId = "FGW_FAC",
    sharedFacilityId = "FGW_SHARED",
    productId = "FGW_PART",
    project = "FGWP",
    since = "2000-01-01T00:00:00Z"
const CASES = "mantle.request.SupportCaseServices.",
    REQUESTS = "mantle.request.RequestServices.",
    SHIPMENTS = "mantle.shipment.ShipmentServices.",
    PROJECTS = "mantle.work.ProjectServices.",
    COMMS = "mantle.party.CommunicationServices.",
    ORDERS = "mantle.order.OrderServices.",
    MOVE = "mantle.shipment.WarehouseTaskServices.move#Stock",
    STORE_REQUIREMENT = "mantle.request.WorkRequirementServices.store#WorkRequirement"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => rows(entity, conditions)[0] || null
const files = recordId => rows("mantle.record.RecordContent", {recordId})
// a service as a user under the grant, in a transaction of its own, so what follows its commit runs too
const as = (username, name, parameters) =>
    grants.granted(username, () => {
        const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
        if (!ec.message.hasError()) return out
        const problem = ec.message.getErrorsString()
        ec.message.clearErrors()
        throw new Error(problem)
    })
function party(partyId, name, roleTypeId, ownerPartyId, person) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: person ? "PtyPerson" : "PtyOrganization", ownerPartyId})
    if (person) call("create#mantle.party.Person", {partyId, firstName: name, lastName: "Spec"})
    else call("create#mantle.party.Organization", {partyId, organizationName: name})
    if (roleTypeId) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(id, permissions, services, organizations) {
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Filtered writes " + id})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: since})
    party(id, id, null, org, true)
    for (const toPartyId of organizations)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: id,
            toPartyId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    if (services.length) grants.services(id, services)
}
// a service as a user whose own permissions decide, for the fixture
function setUp(username, name, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call()
    login("john.doe")
    ec.artifactExecution.disableAuthz()
    return out || {}
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "Filtered Writes Company", "OrgInternal", org)
        party(sister, "Filtered Writes Sister", "OrgInternal", sister)
        party(customer, "Filtered Writes Customer", "Customer", org)
        party(contact, "Shared", null, "_NA_", true)
        user("FGW_ADMIN", ["SUPPORT_POLICY_EDIT", "SUPPORT_CASE_MANAGE", "SUPPORT_CASE_EDIT"], [], [org])
        user("FGW_AGENT", ["SUPPORT_CASE_EDIT"], [], [org])
        user(
            "FGW_WORKER",
            ["STOCK_MOVE"],
            [
                REQUESTS + "create#Request",
                REQUESTS + "create#RequestContent",
                REQUESTS + "update#RequestContent",
                REQUESTS + "add#RequestComment",
                REQUESTS + "delete#RequestComment",
                "mantle.party.PartyServices.create#PartyContent",
                COMMS + "create#CommunicationEventContent",
                "mantle.product.AssetRecordServices.create#AssetContent",
                "mantle.product.EquipmentServices.create#AssetMaintenanceContent",
                MOVE,
                PROJECTS + "request#MilestoneApproval",
                STORE_REQUIREMENT
            ],
            [org]
        )
        user("FGW_LEAD", ["PROJECT_MANAGE"], [PROJECTS + "approve#MilestoneApproval"], [org])
        user(
            "FGW_PACKER",
            ["SHIPMENT_PACK", "SHIPMENT_SHIP"],
            [SHIPMENTS + "create#OrderPartShipment", SHIPMENTS + "create#ShipmentPackage"],
            [org, sister]
        )
        user(
            "FGW_SELLER",
            ["SALES_ORDER_EDIT", "ORDER_APPROVE", "SHIPMENT_PACK"],
            [
                ORDERS + "place#Order",
                ORDERS + "approve#Order",
                ORDERS + "cancel#Order",
                SHIPMENTS + "create#OrderPartShipment",
                SHIPMENTS + "pack#ShipmentProduct",
                SHIPMENTS + "unpack#ShipmentItemIssuance"
            ],
            [org]
        )
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: sister,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        call("create#mantle.facility.Facility", {
            facilityId: sharedFacilityId,
            facilityName: "Filtered Writes Shared Warehouse",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: org,
            assetAllowOtherOwner: "Y"
        })
        call("create#mantle.product.Product", {
            productId,
            productName: "Filtered Writes Part",
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea"
        })
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("a support request filed by one outside the support team becomes a case of the team's queue", {
    when() {
        const {teamPartyId} = setUp("FGW_ADMIN", CASES + "save#ServiceTeam", {organizationPartyId: org, teamName: "Filtered team"})
        setUp("FGW_ADMIN", CASES + "save#ServiceTeamMember", {teamPartyId, partyId: "FGW_AGENT"})
        const {requestCategoryId} = setUp("FGW_ADMIN", CASES + "save#ServiceQueue", {
            organizationPartyId: org,
            description: "Filtered Support",
            responsibleTeamPartyId: teamPartyId,
            visibilityEnumId: "SqvTeam"
        })
        setUp("FGW_ADMIN", CASES + "save#ServiceDefaults", {organizationPartyId: org, defaultCategoryId: requestCategoryId})
        setUp("FGW_ADMIN", CASES + "save#ServiceRequestType", {
            organizationPartyId: org,
            requestTypeEnumId: "RqtSupport",
            serviceEnabled: "Y",
            defaultCategoryId: requestCategoryId
        })
        const {requestId} = as("FGW_WORKER", REQUESTS + "create#Request", {
            requestName: "The customer's printer does not print",
            requestTypeEnumId: "RqtSupport",
            statusId: "ReqSubmitted",
            customerPartyId: customer
        })
        // the case rule runs after the commit, on the service pool
        const end = Date.now() + 4000
        let profile = null
        while (!profile && Date.now() < end) profile = one("mantle.request.support.CaseProfile", {requestId})
        return {profile, request: one("mantle.request.Request", {requestId}), requestCategoryId}
    },
    then({profile, request, requestCategoryId}) {
        profile != null
        request.requestCategoryId == requestCategoryId
        request.organizationPartyId == org
    }
})

feature("a file goes on a request of no organization, on a shared contact and on a message", {
    when() {
        const {requestId} = as("FGW_WORKER", REQUESTS + "create#Request", {
            requestName: "New chairs for the meeting room",
            statusId: "ReqSubmitted",
            filedByPartyId: "FGW_WORKER"
        })
        const {requestContentId} = as("FGW_WORKER", REQUESTS + "create#RequestContent", {
            requestId,
            contentFile: uploadedFile("chairs.txt", "six chairs")
        })
        as("FGW_WORKER", REQUESTS + "update#RequestContent", {requestContentId, description: "The offer"})
        as("FGW_WORKER", "mantle.party.PartyServices.create#PartyContent", {
            partyId: contact,
            contentFile: uploadedFile("card.txt", "a business card")
        })
        const {communicationEventId} = call(COMMS + "create#Message", {
            fromPartyId: "FGW_WORKER",
            toPartyId: contact,
            subject: "Hello",
            body: "The papers you asked for"
        })
        as("FGW_WORKER", COMMS + "create#CommunicationEventContent", {
            communicationEventId,
            contentFile: uploadedFile("papers.txt", "the papers")
        })
        return {
            request: one("mantle.request.Request", {requestId}),
            onRequest: files(requestId),
            onContact: files(contact),
            onMessage: files(communicationEventId)
        }
    },
    then({request, onRequest, onContact, onMessage}) {
        request.organizationPartyId == null
        onRequest.length == 1 && onRequest[0].description == "The offer"
        onContact.length == 1 && onContact[0].userId == "FGW_WORKER"
        onMessage.length == 1
    }
})

feature("a comment is deleted with its file by the one who wrote it", {
    when() {
        const {requestId} = as("FGW_WORKER", REQUESTS + "create#Request", {
            requestName: "A lamp for the meeting room",
            statusId: "ReqSubmitted",
            filedByPartyId: "FGW_WORKER"
        })
        const {communicationEventId} = as("FGW_WORKER", REQUESTS + "add#RequestComment", {requestId, body: "This one, as pictured"})
        as("FGW_WORKER", COMMS + "create#CommunicationEventContent", {
            communicationEventId,
            contentFile: uploadedFile("lamp.txt", "the lamp")
        })
        const before = files(communicationEventId).length
        as("FGW_WORKER", REQUESTS + "delete#RequestComment", {requestId, communicationEventId})
        return {
            before,
            after: files(communicationEventId).length,
            comment: one("mantle.party.communication.CommunicationEvent", {communicationEventId})
        }
    },
    then({before, after, comment}) {
        before == 1 && after == 0
        comment == null || comment.statusId == "CeCancelled"
    }
})

feature("a photograph goes on a sister company's asset at our facility and on its maintenance record", {
    when() {
        const {assetId} = call("create#mantle.product.asset.Asset", {
            assetTypeEnumId: "AstTpEquipment",
            assetName: "The sister's press",
            facilityId: sharedFacilityId,
            ownerPartyId: sister,
            statusId: "AstInUse"
        })
        const {assetMaintenanceId} = call("create#mantle.product.maintenance.AssetMaintenance", {
            assetId,
            statusId: "AsMntInProcess",
            description: "Yearly service"
        })
        as("FGW_WORKER", "mantle.product.AssetRecordServices.create#AssetContent", {
            assetId,
            contentFile: uploadedFile("press.txt", "the press")
        })
        as("FGW_WORKER", "mantle.product.EquipmentServices.create#AssetMaintenanceContent", {
            assetMaintenanceId,
            contentFile: uploadedFile("report.txt", "all in order")
        })
        const of = (recordEntityName, recordId) => rows("mantle.record.RecordContent", {recordEntityName, recordId})
        return {
            onAsset: of("mantle.product.asset.Asset", assetId),
            onMaintenance: of("mantle.product.maintenance.AssetMaintenance", assetMaintenanceId)
        }
    },
    then({onAsset, onMaintenance}) {
        onAsset.length == 1 && onAsset[0].organizationPartyId == sister
        onMaintenance.length == 1
    }
})

feature("our order takes stock a sister company owns at our facility: placed, approved, packed and unpacked, or cancelled", {
    when() {
        const {assetId} = call("mantle.product.AssetServices.receive#Asset", {
            productId,
            quantity: 10,
            facilityId: sharedFacilityId,
            ownerPartyId: sister,
            assetTypeEnumId: "AstTpInventory",
            statusId: "AstAvailable",
            acquireCost: 3
        })
        const order = (orderId, quantity) => {
            call("create#mantle.order.OrderHeader", {
                orderId,
                statusId: "OrderOpen",
                entryDate: ec.user.nowTimestamp,
                currencyUomId: "USD"
            })
            call("create#mantle.order.OrderPart", {
                orderId,
                orderPartSeqId: "01",
                vendorPartyId: org,
                customerPartyId: customer,
                facilityId: sharedFacilityId,
                statusId: "OrderOpen"
            })
            call("create#mantle.order.OrderItem", {
                orderId,
                orderPartSeqId: "01",
                orderItemSeqId: "01",
                itemTypeEnumId: "ItemProduct",
                productId,
                quantity,
                unitAmount: 5
            })
            as("FGW_SELLER", ORDERS + "place#Order", {orderId})
            as("FGW_SELLER", ORDERS + "approve#Order", {orderId})
            return rows("mantle.product.issuance.AssetReservation", {orderId}).map(row => row.assetId)
        }
        const stock = () => {
            const asset = one("mantle.product.asset.Asset", {assetId})
            return [asset.quantityOnHandTotal, asset.availableToPromiseTotal].map(quantity => Number(String(quantity)))
        }
        const reserved = [order("FGW_SELL_1", 2), order("FGW_SELL_2", 3)]
        const afterOrders = stock()
        as("FGW_SELLER", ORDERS + "cancel#Order", {orderId: "FGW_SELL_2"})
        const afterCancel = stock()
        const {shipmentId} = as("FGW_SELLER", SHIPMENTS + "create#OrderPartShipment", {
            orderId: "FGW_SELL_1",
            orderPartSeqId: "01",
            createPackage: true
        })
        // one at a time, so the second adds to the first's issuance
        for (const quantity of [1, 1]) as("FGW_SELLER", SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity})
        const issuances = rows("mantle.product.issuance.AssetIssuance", {assetId}),
            afterPack = stock()
        const entries = rows("mantle.ledger.transaction.AcctgTransAndEntry", {
            assetIssuanceId: issuances[0]?.assetIssuanceId,
            isPosted: "Y",
            debitCreditFlag: "D"
        })
        as("FGW_SELLER", SHIPMENTS + "unpack#ShipmentItemIssuance", {assetIssuanceId: issuances[0]?.assetIssuanceId, quantity: 1})
        const afterUnpack = stock()
        // the piece that stays packed is the order's: a cancel ends the rest of it
        as("FGW_SELLER", ORDERS + "cancel#Order", {orderId: "FGW_SELL_1"})
        return {
            assetId,
            reserved,
            afterOrders,
            afterCancel,
            afterPack,
            afterUnpack,
            afterEnd: stock(),
            ended: one("mantle.order.OrderHeader", {orderId: "FGW_SELL_1"}).statusId,
            issuances,
            entries
        }
    },
    then({assetId, reserved, afterOrders, afterCancel, afterPack, afterUnpack, afterEnd, ended, issuances, entries}) {
        reserved == [[assetId], [assetId]]
        afterOrders == [10, 5]
        afterCancel == [10, 8]
        afterPack == [8, 8]
        afterUnpack == [9, 8]
        afterEnd == [9, 9] && ended == "OrderCompleted"
        issuances.length == 1
        issuances[0].organizationPartyId == sister && issuances[0].issuedByUserId == "FGW_SELLER"
        Number(String(issuances[0].quantity)) == 2
        // in the sister's books, at what the stock cost it
        entries.every(row => row.organizationPartyId == sister)
        entries.reduce((sum, row) => sum + Number(String(row.amount)), 0) == 6
    }
})

feature("a sister company's order is packed at our facility, and part of its stock is moved within it", {
    when() {
        call("create#mantle.facility.Facility", {
            facilityId,
            facilityName: "Filtered Writes Warehouse",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: org
        })
        for (const locationSeqId of ["BULK1", "PICK1"])
            call("create#mantle.facility.FacilityLocation", {
                facilityId,
                locationSeqId,
                locationTypeEnumId: locationSeqId === "PICK1" ? "FltPick" : "FltBulk"
            })
        const {assetId} = call("mantle.product.AssetServices.receive#Asset", {
            productId,
            quantity: 10,
            facilityId,
            locationSeqId: "BULK1",
            ownerPartyId: sister,
            assetTypeEnumId: "AstTpInventory",
            statusId: "AstAvailable"
        })
        const moved = as("FGW_WORKER", MOVE, {operationKey: "fgw-move-1", assetId, quantity: 4, toLocationSeqId: "PICK1"}).result
        const part = {orderId: "FGW_ORDER", orderPartSeqId: "01"}
        call("create#mantle.order.OrderHeader", {
            orderId: part.orderId,
            statusId: "OrderApproved",
            entryDate: ec.user.nowTimestamp,
            currencyUomId: "USD"
        })
        call("create#mantle.order.OrderPart", {
            ...part,
            vendorPartyId: sister,
            customerPartyId: customer,
            facilityId,
            statusId: "OrderApproved"
        })
        call("create#mantle.order.OrderItem", {
            ...part,
            orderItemSeqId: "01",
            itemTypeEnumId: "ItemProduct",
            productId,
            quantity: 2,
            unitAmount: 5
        })
        const {shipmentId} = as("FGW_PACKER", SHIPMENTS + "create#OrderPartShipment", {...part, createPackage: true})
        as("FGW_PACKER", SHIPMENTS + "create#ShipmentPackage", {shipmentId})
        const quantity = id => Number(String(one("mantle.product.asset.Asset", {assetId: id}).quantityOnHandTotal))
        return {
            moved,
            left: quantity(assetId),
            there: quantity(moved.toAssetId),
            owner: one("mantle.product.asset.Asset", {assetId: moved.toAssetId}).ownerPartyId,
            packages: rows("mantle.shipment.ShipmentPackageRouteSeg", {shipmentId})
        }
    },
    then({moved, left, there, owner, packages}) {
        moved.resultCode == "MOVED"
        left == 6
        there == 4
        owner == sister
        packages.length == 2
        packages.every(row => row.organizationPartyId == null)
    }
})

feature("a member of a sister company's project asks for a milestone's approval, its manager gives it, and the member records a requirement", {
    when() {
        call(PROJECTS + "create#Project", {
            workEffortId: project,
            workEffortName: "Filtered writes project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: sister
        })
        for (const [partyId, roleTypeId] of [
            ["FGW_WORKER", "Programmer"],
            ["FGW_LEAD", "ProjectManager"]
        ])
            call("create#mantle.work.effort.WorkEffortParty", {
                workEffortId: project,
                partyId,
                roleTypeId,
                fromDate: since,
                statusId: "WeptAssigned"
            })
        const {workEffortId} = call(PROJECTS + "create#Milestone", {rootWorkEffortId: project, workEffortName: "Design agreed"})
        call(PROJECTS + "store#MilestoneGate", {workEffortId, approvalRequired: "Y", approverPartyId: "FGW_LEAD"})
        const {approvalId} = as("FGW_WORKER", PROJECTS + "request#MilestoneApproval", {workEffortId, comments: "Ready"})
        as("FGW_LEAD", PROJECTS + "approve#MilestoneApproval", {workEffortId, comments: "Agreed"})
        const {requirementId} = as("FGW_WORKER", STORE_REQUIREMENT, {rootWorkEffortId: project, description: "It prints in colour"})
        return {
            approval: one("mantle.approval.Approval", {approvalId}),
            decisions: rows("mantle.approval.ApprovalDecision", {approvalId}),
            requirement: one("mantle.request.requirement.Requirement", {requirementId})
        }
    },
    then({approval, decisions, requirement}) {
        approval.organizationPartyId == sister
        approval.statusId == "ApvApproved"
        decisions.length == 1
        requirement.organizationPartyId == sister
    }
})
