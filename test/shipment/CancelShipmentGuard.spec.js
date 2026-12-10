// cancel#Shipment for a person's call (a screen, REST, an app's service; mr-marble plan/impl-r2-val-a.md): one of the
// warehouse permissions of a shipment's work and a shipment of a facility of the user's organizations; SHIPMENT_PACK or
// SHIPMENT_SHIP for a packed one, and SHIPMENT_UNSHIP too for a shipped one, since cancelling it un-ships it (its packing
// undone, its stock back, its invoices cancelled). Mantle's
// own callers beneath it pass (EntityLib.personCall; the order and return flows cancel shipments that way).
const org = "CSG_ORG",
    other = "CSG_OTHER"
const since = "2000-01-01T00:00:00Z"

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

// cancel#Shipment as the user: its errors, "" when it passes
function cancel(username, shipmentId) {
    return as(username, () => {
        ec.message.pushErrors()
        try {
            ec.service
                .sync()
                .name("mantle.shipment.ShipmentServices.cancel#Shipment")
                .parameters({shipmentId})
                .requireNewTransaction(true)
                .call()
            return ec.message.hasError() ? ec.message.getErrorsString() : ""
        } catch (error) {
            return String(error.message || error)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    })
}
const statusOf = shipmentId =>
    ec.entity.find("mantle.shipment.Shipment").condition("shipmentId", shipmentId).disableAuthz().useCache(false).one().statusId
function shipment(shipmentId, statusId) {
    call("create#mantle.shipment.Shipment", {shipmentId, shipmentTypeEnumId: "ShpTpSales", statusId, fromPartyId: org})
    call("create#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: "01",
        originFacilityId: org + "_FAC"
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("CSG_PICKER", org, ["SHIPMENT_PICK"])
        user("CSG_UNSHIPPER", org, ["SHIPMENT_SHIP", "SHIPMENT_UNSHIP"])
        user("CSG_PACKER", org, ["SHIPMENT_PACK"])
        user("CSG_NOBODY", org, ["SALES_VIEW"])
        user("CSG_OTHER_PICKER", other, ["SHIPMENT_PICK"])
        shipment("CSG_SCHED", "ShipScheduled")
        shipment("CSG_SHIPPED", "ShipShipped")
        shipment("CSG_PACKED", "ShipPacked")
    }
})

feature("a picker of the shipment's organization cancels it; no warehouse permission and another organization are refused", {
    when() {
        const nobody = cancel("csg_nobody", "CSG_SCHED")
        const outsider = cancel("csg_other_picker", "CSG_SCHED")
        const afterRefusals = statusOf("CSG_SCHED")
        return {nobody, outsider, afterRefusals, picker: cancel("csg_picker", "CSG_SCHED"), after: statusOf("CSG_SCHED")}
    },
    then({nobody, outsider, afterRefusals, picker, after}) {
        nobody.includes("PERMISSION_DENIED")
        outsider.includes("RECORD_UNAVAILABLE")
        afterRefusals == "ShipScheduled"
        picker == "" && after == "ShipCancelled"
    }
})

feature("a shipped shipment is cancelled only with SHIPMENT_UNSHIP", {
    when() {
        const picker = cancel("csg_picker", "CSG_SHIPPED")
        const afterPicker = statusOf("CSG_SHIPPED")
        return {picker, afterPicker, unshipper: cancel("csg_unshipper", "CSG_SHIPPED"), after: statusOf("CSG_SHIPPED")}
    },
    then({picker, afterPicker, unshipper, after}) {
        picker.includes("SHIPMENT_UNSHIP") && afterPicker == "ShipShipped"
        unshipper == "" && after == "ShipCancelled"
    }
})

feature("a packed shipment is cancelled with SHIPMENT_PACK or SHIPMENT_SHIP, not by a picker", {
    when() {
        const picker = cancel("csg_picker", "CSG_PACKED")
        const afterPicker = statusOf("CSG_PACKED")
        return {picker, afterPicker, packer: cancel("csg_packer", "CSG_PACKED"), after: statusOf("CSG_PACKED")}
    },
    then({picker, afterPicker, packer, after}) {
        picker.includes("SHIPMENT_PACK") && afterPicker == "ShipPacked"
        packer == "" && after == "ShipCancelled"
    }
})
