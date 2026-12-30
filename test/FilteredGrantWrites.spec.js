// What a user under a filtered grant (MANTLE_USER_ORG; write-filters at refuse) does with records that rightly name no
// organization of theirs, or a sister company's, once the service has answered for the record: a support request filed by one
// outside the support team becomes a case of the team's queue; a file goes on a request of no organization, on a shared
// contact and on a message, where the one who added it and the one who wrote the message change it, a customer their own of a
// request's and staff any, is taken off with its comment,
// and goes on a sister company's asset at our facility; our order takes stock a sister company owns there, issued and taken back
// in the sister's books, a kit's components too, and an asset named for it; a sister company's order is packed at our facility,
// and part of its stock is moved within it; two companies ship one order line in turn, the second what the first left; our
// warehouse receives a sister company's return, which is recorded and credited in the sister's books; a member of a sister company's project asks for a milestone's approval,
// which its manager gives, and records a requirement.
// Each service is granted by name, with the filters, as an application's screens grant it. Standalone: spec-local
// organizations, users, facility, product and project. Run: ./moq test mr-mantle --spec FilteredGrantWrites
const org = "FGW_ORG",
    sister = "FGW_SISTER",
    parent = "FGW_PARENT",
    customer = "FGW_CUST",
    contact = "FGW_CONTACT",
    facilityId = "FGW_FAC",
    sharedFacilityId = "FGW_SHARED",
    productId = "FGW_PART",
    kitId = "FGW_KIT",
    componentId = "FGW_BOLT",
    namedId = "FGW_NAMED",
    project = "FGWP",
    since = "2000-01-01T00:00:00Z"
const CASES = "mantle.request.SupportCaseServices.",
    REQUESTS = "mantle.request.RequestServices.",
    SHIPMENTS = "mantle.shipment.ShipmentServices.",
    PROJECTS = "mantle.work.ProjectServices.",
    COMMS = "mantle.party.CommunicationServices.",
    ORDERS = "mantle.order.OrderServices.",
    ASSETS = "mantle.product.AssetServices.",
    MOVE = "mantle.shipment.WarehouseTaskServices.move#Stock",
    RECEIVE_ITEM = "mantle.order.ReturnServices.receive#ReturnItem",
    STORE_REQUIREMENT = "mantle.request.WorkRequirementServices.store#WorkRequirement",
    REPLACE = [
        "mantle.product.AssetRecordServices.save#AssetContentFile",
        "mantle.product.EquipmentServices.update#AssetMaintenanceContent",
        "mantle.product.EquipmentServices.save#AssetMaintenanceContentFile"
    ]
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => rows(entity, conditions)[0] || null
// of one kind of record: records of two kinds may have the same id
const files = (recordEntityName, recordId) => rows("mantle.record.RecordContent", {recordEntityName, recordId})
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
// a user switch without the password check and login history of the testkit's login, which took much of this spec's time
function signIn(username) {
    if (!ec.user.internalLoginUser(username)) throw new Error("sign-in of " + username + " failed")
}
// what the fixture itself does, as john.doe or a user given; a service by `as` leaves its user signed in
function fixture(username = "john.doe") {
    signIn(username)
    ec.artifactExecution.disableAuthz()
}
// a service as a user whose own permissions decide, for the fixture
function setUp(username, name, parameters) {
    fixture(username)
    const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call()
    fixture()
    return out || {}
}
const number = value => Number(String(value))
// stock of a company in a facility, received
const receive = (id, quantity, ownerPartyId, atFacilityId, fields = {}) =>
    call(ASSETS + "receive#Asset", {
        productId: id,
        quantity,
        facilityId: atFacilityId,
        ownerPartyId,
        assetTypeEnumId: "AstTpInventory",
        statusId: "AstAvailable",
        ...fields
    }).assetId
// our order of one line, still open
function openOrder(orderId, id, quantity, atFacilityId) {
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
        facilityId: atFacilityId,
        statusId: "OrderOpen"
    })
    call("create#mantle.order.OrderItem", {
        orderId,
        orderPartSeqId: "01",
        orderItemSeqId: "01",
        itemTypeEnumId: "ItemProduct",
        productId: id,
        quantity,
        unitAmount: 5
    })
}
// the same, placed and approved by the seller: the assets reserved for it
function approvedOrder(orderId, id, quantity, atFacilityId) {
    openOrder(orderId, id, quantity, atFacilityId)
    as("FGW_SELLER", ORDERS + "place#Order", {orderId})
    as("FGW_SELLER", ORDERS + "approve#Order", {orderId})
    return rows("mantle.product.issuance.AssetReservation", {orderId}).map(row => row.assetId)
}
// an approved return of two parts to a company, for a credit, coming to our warehouse
function customerReturn(returnId, vendorPartyId) {
    const facilityId = "FGW_RETURNS"
    if (!one("mantle.facility.Facility", {facilityId}))
        call("create#mantle.facility.Facility", {
            facilityId,
            facilityName: "Filtered Writes Returns",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: org
        })
    call("create#mantle.order.return.ReturnHeader", {
        returnId,
        vendorPartyId,
        customerPartyId: customer,
        facilityId,
        statusId: "ReturnCreated",
        entryDate: ec.user.nowTimestamp,
        currencyUomId: "USD"
    })
    call("create#mantle.order.return.ReturnItem", {
        returnId,
        returnItemSeqId: "01",
        itemTypeEnumId: "ItemProduct",
        productId,
        returnQuantity: 2,
        returnPrice: 5,
        returnResponseEnumId: "RrspCredit",
        statusId: "ReturnApproved"
    })
    ec.entity.find("mantle.order.return.ReturnHeader").condition({returnId}).updateAll({statusId: "ReturnApproved"})
}
// its shipment, from the customer to the company, at our warehouse, and the receipt of the parts that came
function returnShipment(returnId, ownerPartyId, quantity = 2) {
    const facilityId = "FGW_RETURNS"
    const {shipmentId} = call("mantle.order.ReturnServices.create#ReturnShipment", {returnId})
    if (quantity !== 2) call(SHIPMENTS + "update#ShipmentItem", {shipmentId, productId, quantity})
    ec.entity.find("mantle.shipment.Shipment").condition({shipmentId}).updateAll({statusId: "ShipShipped"})
    call(SHIPMENTS + "receive#ShipmentProduct", {
        shipmentId,
        productId,
        quantityAccepted: quantity,
        ownerPartyId,
        facilityId,
        statusId: "AstOnHold"
    })
    return shipmentId
}
// the reasons in the audit log of an issuance's quantity
const quantityReasons = assetIssuanceId =>
    rows("moqui.entity.EntityAuditLog", {
        changedEntityName: "mantle.product.issuance.AssetIssuance",
        changedFieldName: "quantity",
        pkPrimaryValue: assetIssuanceId
    }).map(row => row.changeReason)

spec({
    setupSpec() {
        fixture()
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
                COMMS + "update#CommunicationEventContent",
                COMMS + "save#CommunicationEventContentFile",
                "mantle.product.AssetRecordServices.create#AssetContent",
                "mantle.product.EquipmentServices.create#AssetMaintenanceContent",
                ...REPLACE,
                MOVE,
                PROJECTS + "request#MilestoneApproval",
                STORE_REQUIREMENT
            ],
            [org]
        )
        user("FGW_KEEPER", ["STOCK_ADJUST"], REPLACE, [org])
        // the maintenance edit counts for who has its view
        user("FGW_MECHANIC", ["MAINTENANCE_RESOURCE_VIEW", "MAINTENANCE_RESOURCE_EDIT"], REPLACE, [org])
        // a customer's: My Account's grant has no organization filter
        user("FGW_CLIENT", ["EXTERNAL_USER"], [], [])
        grants.services("FGW_CLIENT", [REQUESTS + "create#RequestContent", REQUESTS + "update#RequestContent"], [])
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
                SHIPMENTS + "pack#ShipmentAssemblyComponent",
                SHIPMENTS + "unpack#ShipmentItemIssuance",
                ASSETS + "reserve#AssetForOrderItem"
            ],
            [org]
        )
        user("FGW_SENDER", ["SHIPMENT_PACK"], [SHIPMENTS + "create#OrderPartShipment", SHIPMENTS + "update#ShipmentItem"], [sister])
        user("FGW_FORWARDER", ["SHIPMENT_PACK", "STOCK_RECEIVE"], [SHIPMENTS + "create#OrderPartShipment", SHIPMENTS + "deliver#Shipment", RECEIVE_ITEM], [org])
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
        for (const [id, productName] of [
            [productId, "Filtered Writes Part"],
            [kitId, "Filtered Writes Kit"],
            [componentId, "Filtered Writes Bolt"],
            [namedId, "Filtered Writes Named Part"]
        ])
            call("create#mantle.product.Product", {
                productId: id,
                productName,
                productTypeEnumId: id === kitId ? "PtPickAssembly" : "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea"
            })
        call("create#mantle.product.ProductAssoc", {
            productId: kitId,
            toProductId: componentId,
            productAssocTypeEnumId: "PatMfgBom",
            fromDate: since,
            quantity: 2
        })
    },
    setup() {
        fixture()
    },
    cleanup() {
        ec.message.clearErrors()
        signIn("john.doe")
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
            onRequest: files("mantle.request.Request", requestId),
            onContact: files("mantle.party.Party", contact),
            onMessage: files("mantle.party.communication.CommunicationEvent", communicationEventId)
        }
    },
    then({request, onRequest, onContact, onMessage}) {
        request.organizationPartyId == null
        onRequest.length == 1 && onRequest[0].description == "The offer"
        onContact.length == 1 && onContact[0].userId == "FGW_WORKER"
        onMessage.length == 1
    }
})

feature("a customer changes the files they added to their request, and staff any of them", {
    when() {
        fixture()
        const {requestId} = call(REQUESTS + "create#Request", {
            requestName: "A chair with a loose leg",
            statusId: "ReqSubmitted",
            filedByPartyId: "FGW_CLIENT"
        })
        call("create#mantle.request.RequestParty", {requestId, partyId: "FGW_WORKER", roleTypeId: "Assignee", fromDate: since})
        const add = (username, name) =>
            as(username, REQUESTS + "create#RequestContent", {
                requestId,
                contentTypeEnumId: "RqCntUserDefined",
                contentFile: uploadedFile(name, name)
            }).requestContentId
        const theirs = add("FGW_CLIENT", "leg.txt")
        const ours = add("FGW_WORKER", "answer.txt")
        const change = (username, requestContentId, description) => {
            try {
                as(username, REQUESTS + "update#RequestContent", {requestContentId, description})
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message || error)
            }
        }
        const own = change("FGW_CLIENT", theirs, "The leg")
        const another = change("FGW_CLIENT", ours, "The answer")
        const described = () => Object.fromEntries(files("mantle.request.Request", requestId).map(row => [row.recordContentId, row.description]))
        const after = described()
        const byStaff = [theirs, ours].map(id => change("FGW_WORKER", id, "Seen"))
        return {own, another, byStaff, after: [after[theirs], after[ours]], last: Object.values(described())}
    },
    then({own, another, byStaff, after, last}) {
        own == ""
        after[0] == "The leg"
        another.includes("You may change only your own files")
        after[1] != "The answer"
        byStaff.join("") == ""
        last.join() == "Seen,Seen"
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
        const before = files("mantle.party.communication.CommunicationEvent", communicationEventId).length
        as("FGW_WORKER", REQUESTS + "delete#RequestComment", {requestId, communicationEventId})
        return {
            before,
            after: files("mantle.party.communication.CommunicationEvent", communicationEventId).length,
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

// SEC-BAP-246, SEC-BAP-247: who sees an asset or a maintenance record adds a file to it; one who may change it replaces the file,
// stock with STOCK_ADJUST and equipment with MAINTENANCE_RESOURCE_EDIT
feature("a file of stock, of equipment and of a maintenance record is added by who sees them and replaced by who may change them", {
    when() {
        // stock of no product, which no order here takes
        const {assetId: stockId} = call("create#mantle.product.asset.Asset", {
            assetTypeEnumId: "AstTpInventory",
            assetName: "Our pallet",
            facilityId: sharedFacilityId,
            ownerPartyId: org
        })
        const {assetId} = call("create#mantle.product.asset.Asset", {
            assetTypeEnumId: "AstTpEquipment",
            assetName: "Our press",
            facilityId: sharedFacilityId,
            ownerPartyId: org,
            statusId: "AstInUse"
        })
        const {assetMaintenanceId} = call("create#mantle.product.maintenance.AssetMaintenance", {
            assetId,
            statusId: "AsMntInProcess",
            description: "Yearly service"
        })
        const add = (id, name) =>
            as("FGW_WORKER", "mantle.product.AssetRecordServices.create#AssetContent", {
                assetId: id,
                contentFile: uploadedFile(name, "as delivered")
            }).assetContentId
        const pallet = {assetId: stockId, assetContentId: add(stockId, "pallet.txt")}
        const press = {assetId, assetContentId: add(assetId, "press.txt")}
        const {recordContentId} = as("FGW_WORKER", "mantle.product.EquipmentServices.create#AssetMaintenanceContent", {
            assetMaintenanceId,
            contentFile: uploadedFile("report.txt", "all in order")
        })
        const [saveAsset, change, saveReport] = REPLACE
        const answer = (username, name, parameters) => {
            try {
                as(username, name, parameters)
                return ""
            } catch (error) {
                ec.message.clearErrors()
                const text = String(error.message || error)
                return text.includes("PERMISSION_DENIED") ? "PERMISSION_DENIED" : text
            }
        }
        const changes = username => [
            answer(username, saveAsset, {...pallet, contentFile: uploadedFile("pallet2.txt", "the new pallet")}),
            answer(username, saveAsset, {...press, contentFile: uploadedFile("press2.txt", "the new press")}),
            answer(username, change, {assetMaintenanceId, recordContentId, description: "By " + username}),
            answer(username, saveReport, {
                assetMaintenanceId,
                recordContentId,
                contentFile: uploadedFile("report2.txt", "all in order again")
            })
        ]
        const names = () =>
            [
                files("mantle.product.asset.Asset", stockId),
                files("mantle.product.asset.Asset", assetId),
                files("mantle.product.maintenance.AssetMaintenance", assetMaintenanceId)
            ].map(([row]) => [String(row.contentLocation).split("/").pop(), row.description, row.userId])
        const worker = changes("FGW_WORKER"),
            kept = names()
        return {worker, kept, keeper: changes("FGW_KEEPER"), stock: names(), mechanic: changes("FGW_MECHANIC"), all: names()}
    },
    then({worker, kept, keeper, stock, mechanic, all}) {
        const no = "PERMISSION_DENIED"
        const names = (...list) => list.map(([name, description = null]) => [name, description, "FGW_WORKER"])
        worker == [no, no, no, no]
        kept == names(["pallet.txt"], ["press.txt"], ["report.txt"])
        keeper == ["", no, no, no]
        stock == names(["pallet2.txt"], ["press.txt"], ["report.txt"])
        mechanic == [no, "", "", ""]
        all == names(["pallet2.txt"], ["press2.txt"], ["report2.txt", "By FGW_MECHANIC"])
    }
})

feature("our order takes stock a sister company owns at our facility: placed, approved, packed and unpacked, or cancelled", {
    when() {
        const assetId = receive(productId, 10, sister, sharedFacilityId, {acquireCost: 3})
        const stock = () => {
            const asset = one("mantle.product.asset.Asset", {assetId})
            return [asset.quantityOnHandTotal, asset.availableToPromiseTotal].map(number)
        }
        const reserved = [
            approvedOrder("FGW_SELL_1", productId, 2, sharedFacilityId),
            approvedOrder("FGW_SELL_2", productId, 3, sharedFacilityId)
        ]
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
            entries,
            reasons: quantityReasons(issuances[0]?.assetIssuanceId)
        }
    },
    then({assetId, reserved, afterOrders, afterCancel, afterPack, afterUnpack, afterEnd, ended, issuances, entries, reasons}) {
        reserved == [[assetId], [assetId]]
        afterOrders == [10, 5]
        afterCancel == [10, 8]
        afterPack == [8, 8]
        afterUnpack == [9, 8]
        afterEnd == [9, 9] && ended == "OrderCompleted"
        issuances.length == 1
        issuances[0].organizationPartyId == sister && issuances[0].issuedByUserId == "FGW_SELLER"
        number(issuances[0].quantity) == 2
        // in the sister's books, at what the stock cost it
        entries.every(row => row.organizationPartyId == sister)
        entries.reduce((sum, row) => sum + number(row.amount), 0) == 6
        // the second pack and the unpack
        reasons == ["Changed by user FGW_SELLER", "Changed by user FGW_SELLER"]
    }
})

feature("our kit is made of components a sister company owns at our facility, and taken apart again whole", {
    when() {
        const assetId = receive(componentId, 10, sister, sharedFacilityId)
        const orderId = "FGW_KIT_1"
        const onHand = id => number(one("mantle.product.asset.Asset", {assetId: id}).quantityOnHandTotal)
        const reserved = approvedOrder(orderId, kitId, 1, sharedFacilityId)
        const {shipmentId} = as("FGW_SELLER", SHIPMENTS + "create#OrderPartShipment", {
            orderId,
            orderPartSeqId: "01",
            createPackage: true
        })
        as("FGW_SELLER", SHIPMENTS + "pack#ShipmentAssemblyComponent", {
            shipmentId,
            productId: componentId,
            assemblyProductId: kitId,
            quantity: 2
        })
        const {assemblyWorkEffortId: workEffortId} = one("mantle.shipment.Shipment", {shipmentId})
        const issued = rows("mantle.product.issuance.AssetIssuance", {workEffortId})
        const packed = rows("mantle.product.issuance.AssetIssuance", {shipmentId})
        const made = {components: onHand(assetId), kits: rows("mantle.product.receipt.AssetReceipt", {workEffortId})}
        as("FGW_SELLER", SHIPMENTS + "unpack#ShipmentItemIssuance", {assetIssuanceId: packed[0]?.assetIssuanceId})
        return {
            assetId,
            reserved,
            issued,
            packed,
            made,
            back: onHand(assetId),
            kitLeft: onHand(made.kits[0]?.assetId),
            issuedAfter: rows("mantle.product.issuance.AssetIssuance", {workEffortId}),
            reasons: quantityReasons(issued[0]?.assetIssuanceId)
        }
    },
    then({assetId, reserved, issued, packed, made, back, kitLeft, issuedAfter, reasons}) {
        reserved == [assetId]
        issued.length == 1 && issued[0].organizationPartyId == sister && number(issued[0].quantity) == 2
        packed.length == 1 && packed[0].productId == kitId && packed[0].organizationPartyId == org
        made.components == 8
        made.kits.length == 1 && number(made.kits[0].quantityAccepted) == 1
        back == 10 && kitLeft == 0
        issuedAfter.length == 1 && number(issuedAfter[0].quantity) == 0
        reasons == ["Changed by user FGW_SELLER"]
    }
})

feature("an order takes the asset named for it: our own, our parent company's, and a sister's where the facility shares stock", {
    when() {
        party(parent, "Filtered Writes Parent", "OrgInternal", parent)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: org,
            fromRoleTypeId: "OrgInternal",
            toPartyId: parent,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        call("create#mantle.facility.Facility", {
            facilityId: "FGW_SHOP",
            facilityName: "Filtered Writes Shop",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: org
        })
        // each beside an earlier receipt of our own, which the search would take first
        const named = (orderId, ownerPartyId, atFacilityId) => {
            fixture()
            receive(namedId, 1, org, atFacilityId)
            const assetId = receive(namedId, 1, ownerPartyId, atFacilityId)
            openOrder(orderId, namedId, 1, atFacilityId)
            as("FGW_SELLER", ASSETS + "reserve#AssetForOrderItem", {orderId, orderItemSeqId: "01", assetId})
            return {assetId, reserved: rows("mantle.product.issuance.AssetReservation", {orderId}).map(row => row.assetId)}
        }
        return {
            own: named("FGW_NAMED_1", org, "FGW_SHOP"),
            parents: named("FGW_NAMED_2", parent, "FGW_SHOP"),
            sisters: named("FGW_NAMED_3", sister, sharedFacilityId)
        }
    },
    then({own, parents, sisters}) {
        own.reserved == [own.assetId]
        parents.reserved == [parents.assetId]
        sisters.reserved == [sisters.assetId]
    }
})

feature("a message's file is changed by the one who added it and by the one who wrote the message", {
    when() {
        const {communicationEventId} = call(COMMS + "create#Message", {
            fromPartyId: "FGW_WORKER",
            toPartyId: contact,
            subject: "The drawing",
            body: "As we said"
        })
        const {communicationEventContentId} = as("FGW_WORKER", COMMS + "create#CommunicationEventContent", {
            communicationEventId,
            contentFile: uploadedFile("drawing.txt", "the drawing")
        })
        as("FGW_WORKER", COMMS + "update#CommunicationEventContent", {communicationEventContentId, description: "The first drawing"})
        as("FGW_WORKER", COMMS + "save#CommunicationEventContentFile", {
            communicationEventId,
            communicationEventContentId,
            contentFile: uploadedFile("drawing.txt", "the second drawing")
        })
        // added to the message by another
        fixture()
        const added = call(COMMS + "create#CommunicationEventContent", {
            communicationEventId,
            contentFile: uploadedFile("list.txt", "the parts")
        }).communicationEventContentId
        as("FGW_WORKER", COMMS + "update#CommunicationEventContent", {
            communicationEventContentId: added,
            description: "The list of parts"
        })
        const file = recordContentId => one("mantle.record.RecordContent", {recordContentId})
        const own = file(communicationEventContentId)
        return {own, text: ec.resource.getLocationText(own.contentLocation, false), added: file(added)}
    },
    then({own, text, added}) {
        own.description == "The first drawing" && own.userId == "FGW_WORKER"
        text == "the second drawing"
        added.description == "The list of parts" && added.userId != "FGW_WORKER"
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
        const assetId = receive(productId, 10, sister, facilityId, {locationSeqId: "BULK1"})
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
        const quantity = id => number(one("mantle.product.asset.Asset", {assetId: id}).quantityOnHandTotal)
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

feature("two companies ship one order line in turn, and the second ships what the first left", {
    when() {
        const part = {orderId: "FGW_TURNS", orderPartSeqId: "01"}
        const [from, to] = ["FGW_TURNS_S", "FGW_TURNS_O"]
        for (const [id, ownerPartyId] of [[from, sister], [to, org]])
            call("create#mantle.facility.Facility", {
                facilityId: id,
                facilityName: "Filtered Writes " + id,
                facilityTypeEnumId: "FcTpWarehouse",
                ownerPartyId
            })
        call("create#mantle.order.OrderHeader", {
            orderId: part.orderId,
            statusId: "OrderApproved",
            entryDate: ec.user.nowTimestamp,
            currencyUomId: "USD"
        })
        call("create#mantle.order.OrderPart", {...part, vendorPartyId: sister, customerPartyId: org, statusId: "OrderApproved"})
        call("create#mantle.order.OrderItem", {
            ...part,
            orderItemSeqId: "01",
            itemTypeEnumId: "ItemProduct",
            productId,
            quantity: 5,
            unitAmount: 5
        })
        const create = SHIPMENTS + "create#OrderPartShipment"
        // the sister sends two of the five from one of its warehouses to another, and we the rest from ours
        const first = as("FGW_SENDER", create, {...part, originFacilityId: from, destinationFacilityId: from}).shipmentId
        as("FGW_SENDER", SHIPMENTS + "update#ShipmentItem", {shipmentId: first, productId, quantity: 2})
        const second = as("FGW_FORWARDER", create, {...part, originFacilityId: to, destinationFacilityId: to}).shipmentId
        let more = null
        const said = grants.granted("FGW_FORWARDER", () => {
            more = ec.service.sync().name(create).parameters(part).call()
            const text = ec.message.messagesString
            ec.message.clearAll()
            return text
        })
        const shipped = shipmentId => rows("mantle.shipment.ShipmentItem", {shipmentId}).map(row => number(row.quantity))
        return {first: shipped(first), second: shipped(second), more, said}
    },
    then({first, second, more, said}) {
        first.join() == "2"
        second.join() == "3"
        !more?.shipmentId
        said.includes("is already on shipments")
    }
})

feature("our warehouse receives a sister company's return and a part more, and the sister's books credit what was authorized", {
    when() {
        const returnId = "FGW_RETURN"
        customerReturn(returnId, sister)
        const shipmentId = returnShipment(returnId, sister, 3)
        as("FGW_FORWARDER", SHIPMENTS + "deliver#Shipment", {shipmentId})
        return {
            shipment: one("mantle.shipment.Shipment", {shipmentId}),
            item: one("mantle.order.return.ReturnItem", {returnId}),
            credits: rows("mantle.account.invoice.Invoice", {toPartyId: sister, fromPartyId: customer, invoiceTypeEnumId: "InvoiceReturn"})
        }
    },
    then({shipment, item, credits}) {
        shipment.statusId == "ShipDelivered"
        number(item.receivedQuantity) == 2
        item.statusId == "ReturnCompleted"
        credits.length == 1
        number(credits[0].invoiceTotal) == 10
    }
})

feature("a sister company's return comes back in two shipments, with a line of it still out: each part is recorded for it", {
    when() {
        const returnId = "FGW_RET_PARTS"
        customerReturn(returnId, sister)
        const shipmentIds = [1, 1].map(quantity => returnShipment(returnId, sister, quantity))
        call("create#mantle.order.return.ReturnItem", {
            returnId,
            returnItemSeqId: "02",
            itemTypeEnumId: "ItemProduct",
            productId: componentId,
            returnQuantity: 1,
            returnPrice: 5,
            returnResponseEnumId: "RrspCredit",
            statusId: "ReturnApproved"
        })
        const parts = shipmentIds.map(shipmentId => {
            as("FGW_FORWARDER", SHIPMENTS + "deliver#Shipment", {shipmentId})
            const item = one("mantle.order.return.ReturnItem", {returnId, returnItemSeqId: "01"})
            return [item.receivedQuantity, item.returnQuantity].map(number)
        })
        return {parts}
    },
    then({parts}) {
        parts == [[1, 1], [2, 2]]
    }
})

feature("one shipment brings returns of two companies: ours is credited as it is delivered, the sister's waits for its settlement", {
    when() {
        // the first by its id is of the company that settles
        const [settled, ours] = ["FGW_RET_BOTH_1", "FGW_RET_BOTH_2"]
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: sister,
            settings: {returnSettlementRequired: "Y"},
            changeReason: "Spec switch"
        })
        customerReturn(settled, sister)
        customerReturn(ours, org)
        const [shipmentId, other] = [returnShipment(settled, sister), returnShipment(ours, org)]
        ec.artifactExecution.disableEntityEca()
        for (const entity of ["mantle.shipment.ShipmentItemSource", "mantle.product.receipt.AssetReceipt"])
            ec.entity.find(entity).condition({shipmentId: other}).updateAll({shipmentId})
        ec.artifactExecution.enableEntityEca()
        const items = () => [settled, ours].map(returnId => one("mantle.order.return.ReturnItem", {returnId}))
        // Warehouse's receipt is for returns that all wait for their settlement
        let refusal = ""
        try {
            fixture()
            setUp("john.doe", "mantle.shipment.WarehouseTaskServices.receive#ReturnItems", {
                shipmentId,
                facilityId: "FGW_RETURNS",
                itemList: [settled, ours].map(returnId => ({returnId, returnItemSeqId: "01", quantityAccepted: 1}))
            })
            refusal = ec.message.getErrorsString()
        } catch (error) {
            refusal = String(error.message)
        }
        ec.message.clearErrors()
        fixture()
        const before = items().map(item => number(item.receivedQuantity ?? 0))
        as("FGW_FORWARDER", SHIPMENTS + "deliver#Shipment", {shipmentId})
        return {refusal, before, items: items()}
    },
    then({refusal, before, items}) {
        refusal.includes("RETURN_SETTLEMENT_OFF")
        before == [0, 0]
        items.map(item => number(item.receivedQuantity)) == [2, 2]
        items.map(item => item.statusId) == ["ReturnReceived", "ReturnCompleted"]
    }
})

feature("a receiver records a return item from its receipt, once with the delivery, and one on no shipment", {
    when() {
        const [shipped, brought] = ["FGW_RET_SHIP", "FGW_RET_HAND"]
        for (const returnId of [shipped, brought]) customerReturn(returnId, org)
        const shipmentId = returnShipment(shipped, org)
        const receive = returnId => as("FGW_FORWARDER", RECEIVE_ITEM, {returnId, returnItemSeqId: "01", receivedQuantity: 2})
        const received = returnId => number(one("mantle.order.return.ReturnItem", {returnId}).receivedQuantity)
        receive(shipped)
        const before = received(shipped)
        as("FGW_FORWARDER", SHIPMENTS + "deliver#Shipment", {shipmentId})
        receive(brought)
        return {before, after: received(shipped), byHand: received(brought)}
    },
    then({before, after, byHand}) {
        before == 2
        after == 2
        byHand == 2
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
