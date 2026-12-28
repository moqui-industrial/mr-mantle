// pack#ShipmentProduct for a person's call (a screen, REST, an app's service; mr-marble plan/impl-r2-stock.md, Shipment
// Detail's in-row pack): the warehouse pack permission (SHIPMENT_PACK) and a shipment leaving a facility of the user's
// organizations; Mantle's own callers beneath it pass (EntityLib.personCall). A packer of the organization passes the guard (a
// service product then packs nothing, with a message), a user without SHIPMENT_PACK and another organization's packer are
// refused; pack#ShipmentItemSource of a source line the same, and another organization's packer is refused
// pack#ShipmentAssemblyComponent, unpack#ShipmentItemIssuance (by the issuance's shipment) and add#ItemToPackage.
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
function pack(
    username,
    service = "pack#ShipmentProduct",
    parameters = {shipmentId: "PSG_SHIP", productId: "PSG_SERVICE", quantity: 1}
) {
    return as(username, () => {
        ec.message.pushErrors()
        try {
            ec.service
                .sync()
                .name(service.includes(".") ? service : "mantle.shipment.ShipmentServices." + service)
                .parameters(parameters)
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
        user("PSG_OTHER_RECEIVER", other, ["STOCK_RECEIVE"])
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
        call("create#mantle.shipment.ShipmentItem", {shipmentId: "PSG_SHIP", productId: "PSG_SERVICE", quantity: 1})
        // a pick assembly's work effort in the organization's warehouse, with nothing issued to it
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId: "PSG_WE",
            workEffortTypeEnumId: "WetTask",
            statusId: "WeInProgress",
            facilityId: org + "_FAC",
            ownerPartyId: org
        })
        call("create#mantle.shipment.ShipmentItemSource", {
            shipmentItemSourceId: "PSG_SIS",
            shipmentId: "PSG_SHIP",
            productId: "PSG_SERVICE",
            quantity: 1,
            quantityNotHandled: 1
        })
        call("create#mantle.product.asset.Asset", {
            assetId: "PSG_ASSET",
            assetTypeEnumId: "AstTpInventory",
            statusId: "AstAvailable",
            productId: "PSG_SERVICE",
            ownerPartyId: org,
            facilityId: org + "_FAC",
            hasQuantity: "Y",
            quantityOnHandTotal: 0,
            availableToPromiseTotal: 0
        })
        call("create#mantle.product.issuance.AssetIssuance", {
            assetIssuanceId: "PSG_ISS",
            assetId: "PSG_ASSET",
            shipmentId: "PSG_SHIP",
            productId: "PSG_SERVICE",
            quantity: 1,
            issuedDate: ec.user.nowTimestamp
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

// the lower-level pack of one source line, which Marble's Items tab posts (packItemSource), is guarded the same way
feature("pack#ShipmentItemSource refuses one without SHIPMENT_PACK and another organization's packer", {
    when() {
        const source = {shipmentItemSourceId: "PSG_SIS", quantity: 1}
        return {
            picker: pack("psg_picker", "pack#ShipmentItemSource", source),
            outsider: pack("psg_other_packer", "pack#ShipmentItemSource", source),
            missing: pack("psg_packer", "pack#ShipmentItemSource", {shipmentItemSourceId: "PSG_NO_SUCH", quantity: 1})
        }
    },
    then({picker, outsider, missing}) {
        picker.includes("PERMISSION_DENIED")
        outsider.includes("RECORD_UNAVAILABLE")
        missing.includes("RECORD_UNAVAILABLE")
    }
})

// packing by scan (Shipment Detail's and Pack Shipment's scan) asks the same of its own caller: the pack services it calls
// beneath it see a Mantle service under them and pass (plans/archive/Big-Reviews1.md 1.4)
feature("pack#ShipmentProductScan refuses one without SHIPMENT_PACK and another organization's packer", {
    when() {
        const scan = {shipmentId: "PSG_SHIP", scanInput: "PSG_SERVICE", quantity: 1}
        return {
            packer: pack("psg_packer", "pack#ShipmentProductScan", scan),
            picker: pack("psg_picker", "pack#ShipmentProductScan", scan),
            outsider: pack("psg_other_packer", "pack#ShipmentProductScan", scan)
        }
    },
    then({packer, picker, outsider}) {
        packer == ""
        picker.includes("PERMISSION_DENIED")
        outsider.includes("RECORD_UNAVAILABLE")
    }
})

// making the kits whose components are issued (Shipment Detail's and Pack Shipment's Produce) packs them through
// pack#ShipmentProduct beneath it and receives them, so it asks for itself: the shipment's pack check, and without a shipment
// the receive permission, in the work effort's facility (plans/archive/Big-Reviews1.md 1.4)
feature("produce#AvailableAssemblies refuses one without SHIPMENT_PACK and another organization's packer or receiver", {
    when() {
        const produce = (username, parameters) =>
            pack(username, "mantle.work.ManufacturingServices.produce#AvailableAssemblies", {
                workEffortId: "PSG_WE",
                ...parameters
            })
        return {
            packer: produce("psg_packer", {shipmentId: "PSG_SHIP"}),
            picker: produce("psg_picker", {shipmentId: "PSG_SHIP"}),
            outsider: produce("psg_other_packer", {shipmentId: "PSG_SHIP"}),
            noShipment: produce("psg_packer", {}),
            otherReceiver: produce("psg_other_receiver", {})
        }
    },
    then({packer, picker, outsider, noShipment, otherReceiver}) {
        packer == ""
        picker.includes("PERMISSION_DENIED")
        outsider.includes("RECORD_UNAVAILABLE")
        noShipment.includes("PERMISSION_DENIED")
        otherReceiver.includes("RECORD_UNAVAILABLE")
    }
})

// the Items tab's other packing posts: each refused to another organization's packer, nothing changed
feature(
    "pack#ShipmentAssemblyComponent, unpack#ShipmentItemIssuance and add#ItemToPackage refuse another organization's packer",
    {
        when() {
            return {
                assembly: pack("psg_other_packer", "pack#ShipmentAssemblyComponent", {
                    shipmentId: "PSG_SHIP",
                    productId: "PSG_SERVICE",
                    quantity: 1
                }),
                unpack: pack("psg_other_packer", "unpack#ShipmentItemIssuance", {assetIssuanceId: "PSG_ISS"}),
                addToPackage: pack("psg_other_packer", "add#ItemToPackage", {
                    shipmentId: "PSG_SHIP",
                    productId: "PSG_SERVICE",
                    quantity: 1
                }),
                issued: ec.entity
                    .find("mantle.product.issuance.AssetIssuance")
                    .condition("assetIssuanceId", "PSG_ISS")
                    .disableAuthz()
                    .one().quantity,
                packages: ec.entity
                    .find("mantle.shipment.ShipmentPackage")
                    .condition("shipmentId", "PSG_SHIP")
                    .disableAuthz()
                    .count()
            }
        },
        then({assembly, unpack, addToPackage, issued, packages}) {
            assembly.includes("RECORD_UNAVAILABLE")
            unpack.includes("RECORD_UNAVAILABLE")
            addToPackage.includes("RECORD_UNAVAILABLE")
            Number(String(issued)) == 1 && packages == 0
        }
    }
)
