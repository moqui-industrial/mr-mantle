// pack#ShipmentProduct for a person's call (a screen, REST, an app's service; mr-marble plan/impl-r2-stock.md, Shipment
// Detail's in-row pack): the warehouse pack permission (SHIPMENT_PACK) and a shipment leaving a facility of the user's
// organizations; Mantle's own callers beneath it pass (EntityLib.personCall). A packer of the organization passes the guard (a
// service product then packs nothing, with a message), a user without SHIPMENT_PACK and another organization's packer are
// refused.
const org = "PSG_ORG",
    other = "PSG_OTHER"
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
function pack(username) {
    return as(username, () => {
        ec.message.pushErrors()
        try {
            ec.service
                .sync()
                .name("mantle.shipment.ShipmentServices.pack#ShipmentProduct")
                .parameters({shipmentId: "PSG_SHIP", productId: "PSG_SERVICE", quantity: 1})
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

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("PSG_PACKER", org, ["SHIPMENT_PACK"])
        user("PSG_PICKER", org, ["SHIPMENT_PICK"])
        user("PSG_OTHER_PACKER", other, ["SHIPMENT_PACK"])
        call("create#mantle.product.Product", {
            productId: "PSG_SERVICE",
            productTypeEnumId: "PtService",
            productName: "Spec service"
        })
        call("create#mantle.shipment.Shipment", {
            shipmentId: "PSG_SHIP",
            shipmentTypeEnumId: "ShpTpSales",
            statusId: "ShipPicked",
            fromPartyId: org
        })
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: "PSG_SHIP",
            shipmentRouteSegmentSeqId: "01",
            originFacilityId: org + "_FAC"
        })
    }
})

feature(
    "a packer of the shipment's organization packs; one without SHIPMENT_PACK and another organization's packer are refused",
    {
        when() {
            return {packer: pack("psg_packer"), picker: pack("psg_picker"), outsider: pack("psg_other_packer")}
        },
        then({packer, picker, outsider}) {
            packer == ""
            picker.includes("PERMISSION_DENIED")
            outsider.includes("RECORD_UNAVAILABLE")
        }
    }
)
