// receive#ShipmentProduct and receive#EntireShipment for a person's call (Marble's Shipment Detail Receive and Receive All, Find
// Shipment's bulk receive; plans/archive/Big-Reviews1.md 1.4): the receive permission (STOCK_RECEIVE), an incoming shipment that is not
// one of the kinds with a guarded receipt of their own (a purchase receipt, a customer return, a transfer), and the facility
// received into, the shipment's destination, one of the user's organizations (ShipmentRecords.js requirePersonReceive). Mantle's
// own receipts beneath (receive#ShipmentStock, receive#EntireShipment's lines) and a call with no user pass. A receiver of the
// organization receives an incoming shipment's line; a user without STOCK_RECEIVE, another organization's receiver, another
// facility than the destination, an outgoing shipment, a purchase receipt, a shipment not found and another organization as
// owner are refused; a supplier as owner (consignment stock) is not, and a system administrator receives a purchase line raw.
// A cost is given by who reads the accounting (ACCOUNTING_VIEW) and by an administrator, not by a receiver without it, whose
// receipt takes the order line's.
// Run: ./moq test mr-mantle --spec ReceiveShipmentGuard
const org = "RSG_ORG",
    other = "RSG_OTHER"
const since = "2000-01-01T00:00:00Z"
const S = "mantle.shipment.ShipmentServices."

function receive(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        ec.service
            .sync()
            .name(S + service)
            .parameters(parameters)
            .requireNewTransaction(true)
            .call()
        return ec.message.hasError() ? ec.message.getErrorsString() : ""
    } catch (error) {
        return String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function organization(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    call("create#mantle.facility.Facility", {
        facilityId: partyId + "_FAC",
        facilityTypeEnumId: "FcTpWarehouse",
        ownerPartyId: partyId
    })
}
function user(partyId, organizationPartyId, permissions) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: partyId})
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: since})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
// a shipped shipment of a type to the organization's warehouse, with one line of the spec's product
function shipment(shipmentId, shipmentTypeEnumId) {
    call("create#mantle.shipment.Shipment", {shipmentId, shipmentTypeEnumId, statusId: "ShipShipped", toPartyId: org})
    call("create#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: "01",
        destinationFacilityId: org + "_FAC"
    })
    call("create#mantle.shipment.ShipmentItem", {shipmentId, productId: "RSG_PART", quantity: 5})
}
const receipts = shipmentId =>
    ec.entity.find("mantle.product.receipt.AssetReceipt").condition("shipmentId", shipmentId).disableAuthz().count()

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("RSG_RECEIVER", org, ["STOCK_RECEIVE"])
        user("RSG_COSTER", org, ["STOCK_RECEIVE", "ACCOUNTING_VIEW"])
        user("RSG_PICKER", org, ["SHIPMENT_PICK"])
        user("RSG_OTHER_RECEIVER", other, ["STOCK_RECEIVE"])
        call("create#mantle.product.Product", {
            productId: "RSG_PART",
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            productName: "Spec part"
        })
        call("create#mantle.party.Party", {partyId: "RSG_SUPPLIER", partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: "RSG_SUPPLIER", organizationName: "RSG supplier"})
        call("create#mantle.party.PartyRole", {partyId: "RSG_SUPPLIER", roleTypeId: "Supplier"})
        shipment("RSG_IN", "ShpTpIncoming")
        shipment("RSG_OUT", "ShpTpSales")
        shipment("RSG_PO", "ShpTpPurchase")
        // an incoming shipment of an order's line at 4 a piece
        shipment("RSG_COST", "ShpTpIncoming")
        const orderId = "RSG_ORDER",
            line = {orderId, orderItemSeqId: "01"}
        call("create#mantle.order.OrderHeader", {orderId, statusId: "OrderApproved", currencyUomId: "USD"})
        call("create#mantle.order.OrderPart", {
            orderId,
            orderPartSeqId: "01",
            statusId: "OrderApproved",
            vendorPartyId: "RSG_SUPPLIER",
            customerPartyId: org
        })
        call("create#mantle.order.OrderItem", {
            ...line,
            orderPartSeqId: "01",
            itemTypeEnumId: "ItemInventory",
            productId: "RSG_PART",
            quantity: 5,
            unitAmount: 4
        })
        call("create#mantle.shipment.ShipmentItemSource", {...line, shipmentId: "RSG_COST", productId: "RSG_PART", quantity: 5})
    }
})

feature("a receiver of the organization receives an incoming shipment's line; the others are refused and receive nothing", {
    when() {
        const line = (shipmentId, more = {}) => ({shipmentId, productId: "RSG_PART", quantityAccepted: 1, ...more})
        return {
            picker: receive("rsg_picker", "receive#ShipmentProduct", line("RSG_IN")),
            pickerAll: receive("rsg_picker", "receive#EntireShipment", {shipmentId: "RSG_IN"}),
            outsider: receive("rsg_other_receiver", "receive#ShipmentProduct", line("RSG_IN")),
            elsewhere: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_IN", {facilityId: other + "_FAC"})),
            outgoing: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_OUT")),
            purchase: receive("rsg_receiver", "receive#EntireShipment", {shipmentId: "RSG_PO"}),
            missing: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_NO_SUCH")),
            otherOwner: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_IN", {ownerPartyId: other})),
            refusedReceipts: receipts("RSG_IN") + receipts("RSG_OUT") + receipts("RSG_PO"),
            receiver: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_IN")),
            consignment: receive("rsg_receiver", "receive#ShipmentProduct", line("RSG_IN", {ownerPartyId: "RSG_SUPPLIER"})),
            admin: receive("john.doe", "receive#ShipmentProduct", line("RSG_PO")),
            received: receipts("RSG_IN"),
            adminReceived: receipts("RSG_PO")
        }
    },
    then({picker, pickerAll, outsider, elsewhere, outgoing, purchase, missing, otherOwner, refusedReceipts, receiver,
          consignment, admin, received, adminReceived}) {
        picker.includes("PERMISSION_DENIED")
        pickerAll.includes("PERMISSION_DENIED")
        outsider.includes("RECORD_UNAVAILABLE")
        elsewhere.includes("FACILITY_MISMATCH")
        outgoing.includes("SHIPMENT_NOT_INCOMING")
        purchase.includes("RECEIPT_PATH")
        missing.includes("RECORD_UNAVAILABLE")
        otherOwner.includes("RECORD_UNAVAILABLE")
        refusedReceipts == 0
        receiver == ""
        consignment == ""
        admin == ""
        received == 2
        adminReceived == 1
    }
})

feature("a receipt's cost is given by who reads the accounting; with none given it is the order line's", {
    when() {
        const line = {shipmentId: "RSG_COST", productId: "RSG_PART", quantityAccepted: 1}
        const costs = () =>
            Array.from(
                ec.entity.find("mantle.product.asset.Asset").condition("acquireShipmentId", "RSG_COST").orderBy("assetId").disableAuthz().list(),
                asset => Number(String(asset.acquireCost))
            )
        const receiverGives = receive("rsg_receiver", "receive#ShipmentProduct", {...line, acquireCost: 6})
        const none = costs()
        return {
            receiverGives,
            none,
            receiver: receive("rsg_receiver", "receive#ShipmentProduct", line),
            coster: receive("rsg_coster", "receive#ShipmentProduct", {...line, acquireCost: 6}),
            admin: receive("john.doe", "receive#ShipmentProduct", {...line, acquireCost: 7}),
            // the two that are left, with Receive Entire Shipment
            all: receive("rsg_receiver", "receive#EntireShipment", {shipmentId: "RSG_COST"}),
            costs: costs()
        }
    },
    then({receiverGives, none, receiver, coster, admin, all, costs}) {
        receiverGives.includes("COST_NOT_PERMITTED") && none.length == 0
        [receiver, coster, admin, all] == ["", "", "", ""]
        costs == [4, 6, 7, 4]
    }
})
