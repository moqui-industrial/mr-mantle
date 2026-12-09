// Un-Ship (mantle.shipment.WarehouseTaskServices.unship#Shipment, Marble ERP's ShipmentDetail): a shipped shipment goes back
// to Packed and a delivered one back to Shipped, each with a reason, only for a holder of SHIPMENT_UNSHIP; a holder of
// SHIPMENT_SHIP alone is refused, another organization's shipment is not available, a packed one is not shipped, and a
// retry answers the first. The shipments are written directly at their status: the rule is the status step and its
// guards, not how the shipment got there.
const T = "mantle.shipment.WarehouseTaskServices."
const org = "WUS_ORG",
    other = "WUS_OTHER"
const since = "2000-01-01T00:00:00Z"
const statusOf = shipmentId =>
    ec.entity.find("mantle.shipment.Shipment").condition("shipmentId", shipmentId).disableAuthz().one().statusId

function as(username, action) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function invoke(service, parameters) {
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const unship = (username, parameters) => as(username, () => invoke(T + "unship#Shipment", parameters))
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
function user(partyId, permissions) {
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
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
function shipment(shipmentId, statusId, owner = org) {
    call("create#mantle.shipment.Shipment", {shipmentId, shipmentTypeEnumId: "ShpTpSales", statusId, fromPartyId: owner})
    call("create#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: "01",
        originFacilityId: owner + "_FAC"
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("WUS_SUPERVISOR", ["SHIPMENT_UNSHIP"])
        user("WUS_SHIPPER", ["SHIPMENT_SHIP"])
        shipment("WUS_SHIPPED", "ShipShipped")
        shipment("WUS_DELIVERED", "ShipDelivered")
        shipment("WUS_PACKED", "ShipPacked")
        shipment("WUS_OTHERS", "ShipShipped", other)
    }
})

feature("a holder takes a shipped shipment back to packed with a reason, and a retry answers the first", {
    when() {
        const noReason = unship("wus_supervisor", {operationKey: "wus-1", shipmentId: "WUS_SHIPPED"})
        const first = unship("wus_supervisor", {operationKey: "wus-2", shipmentId: "WUS_SHIPPED", reason: "Truck missed"})
        const again = unship("wus_supervisor", {operationKey: "wus-2", shipmentId: "WUS_SHIPPED", reason: "Truck missed"})
        return {noReason, first, again, status: statusOf("WUS_SHIPPED")}
    },
    then({noReason, first, again, status}) {
        noReason.error.includes("REASON_REQUIRED")
        first.error == ""
        first.result.resultCode == "UNSHIPPED"
        first.result.reason == "Truck missed"
        again.result.alreadyApplied == true
        status == "ShipPacked"
    }
})

feature("a delivered shipment goes back to shipped; a packed one is not shipped", {
    when() {
        const undeliver = unship("wus_supervisor", {operationKey: "wus-3", shipmentId: "WUS_DELIVERED", reason: "Not received"})
        const packed = unship("wus_supervisor", {operationKey: "wus-4", shipmentId: "WUS_PACKED", reason: "x"})
        return {undeliver, packed, status: statusOf("WUS_DELIVERED")}
    },
    then({undeliver, packed, status}) {
        undeliver.result.resultCode == "UNDELIVERED"
        status == "ShipShipped"
        packed.error.includes("NOT_SHIPPED")
    }
})

feature("a shipper without SHIPMENT_UNSHIP is refused, and another organization's shipment is not available", {
    when() {
        const shipper = unship("wus_shipper", {operationKey: "wus-5", shipmentId: "WUS_OTHERS", reason: "x"})
        const others = unship("wus_supervisor", {operationKey: "wus-6", shipmentId: "WUS_OTHERS", reason: "x"})
        return {shipper, others, status: statusOf("WUS_OTHERS")}
    },
    then({shipper, others, status}) {
        shipper.error.includes("PERMISSION_DENIED")
        others.error.includes("RECORD_UNAVAILABLE")
        status == "ShipShipped"
    }
})
